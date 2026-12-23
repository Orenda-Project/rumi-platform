'use strict';
/**
 * Outbound language guard — a teacher who chose a language never reads English.
 *
 * Copy is localized at its source, but much of the bot was written English
 * first (and many fixed messages exist only in en/ur/ar/es), so a missed
 * string, an 'en' fallback or an LLM answering in English would still reach a
 * teacher who chose Hindi or Urdu. Every outbound text passes through
 * ensureFor() just before it is sent (messaging/index.js wires it in for every
 * channel): a paragraph that reads as English makes the whole message go
 * through one translation call into the RECIPIENT's language (parts already in
 * that language are kept as they are), and a `language.leak` line is logged so
 * the source can be fixed. It never blocks or fails a send: on any error,
 * timeout, unknown recipient or English-language teacher the text is returned
 * unchanged. RUMI_FEATURE_LANGUAGE_GUARD=off switches it off.
 *
 * The recipient's language counts only when it is really theirs: chosen
 * (language_locked) or on a deployment with auto-detection switched off.
 *
 * Detection is a stopword count, not a model: English function words that are
 * not also common words in Portuguese or Spanish ("a", "no", "me", "for",
 * "use", "time" are left out on purpose). A paragraph is English when at
 * least MIN_ENGLISH_HITS of its words — and at least ENGLISH_RATIO of them —
 * are on the list; Hindi, Urdu or Bengali in their own scripts score 0.
 * Command words ("menu", "quiz") and URLs never count.
 *
 * Ported from the Nova Escola instance (one deployment-wide FORCED_LANGUAGE).
 */
const { LANGUAGES } = require('../../config/supported-languages');
const overrides = require('../../config/feature-overrides');
const { isAutoDetectEnabled } = require('../../config/language-policy');
const { COMMAND_WORDS } = require('./command-words');
const { logToFile } = require('../../utils/logger');

const GUARD_FEATURE_ID = 'language_guard';
const MIN_WORDS = 4;
const MIN_ENGLISH_HITS = 2;
const ENGLISH_RATIO = 0.2;
const TRANSLATE_TIMEOUT_MS = 10000;
const CACHE_LIMIT = 500;
const RECIPIENT_TTL_MS = 20 * 1000;
const MAX_TRANSLATION_TOKENS = 4000;
const DEFAULT_MODEL = 'openai/gpt-4o-mini';

const ENGLISH_WORDS = new Set([
  'the', 'and', 'you', 'your', 'yours', 'is', 'are', 'was', 'were', 'to', 'of', 'with', 'this', 'that',
  'these', 'those', 'will', 'would', 'have', 'has', 'had', 'please', 'i', "i'm", "i'll", 'my', 'we', 'our',
  'can', 'could', 'what', 'which', 'who', 'when', 'where', 'how', 'it', "it's", 'its', 'be', 'been', 'from',
  'by', 'on', 'at', 'an', 'or', 'if', 'not', 'all', 'any', 'there', 'their', 'they', 'them', 'here',
  'about', 'into', 'than', 'then', 'just', 'also', 'should', 'may', 'might', "don't", "can't", "couldn't",
  "you're", "you'll", "let's", 'get', 'got', 'like', 'want', 'need', 'send', 'sent', 'reply', 'try', 'again',
  'sorry', 'thank', 'thanks', 'ready', 'lesson', 'teacher', 'students', 'student', 'class', 'now', 'only',
  'some', 'more', 'one', 'each', 'every', 'after', 'before', 'while', 'until', 'because', 'did', 'does',
  'done', 'make', 'made', 'see', 'help', 'start', 'started', 'still', 'yet', 'very', 'great', 'good',
]);

// Which argument of each send method carries teacher-facing text. A number is
// a positional argument (0 is the recipient); { arg, keys, labels } names the
// fields of an options object: `keys` are message text (translated when they
// read as English), `labels` are short UI strings with their length cap
// (translated outright for a teacher with a chosen non-English language).
// Interactive button titles are sent by their callers through
// translateLabelsFor where it matters (onboarding.service.js).
const TEXT_ARGS = {
  sendMessage: 1,
  sendDocument: 3,
  sendImage: 2,
  sendVideo: 3,
  sendInteractiveButtons: { arg: 1, keys: ['body'], buttons: true },
  sendInteractiveMessage: { arg: 1, keys: ['body'] },
  // A WhatsApp Flow's card: "Quick setup — tell us a little about you." / Get started
  sendFlow: { arg: 1, keys: ['body'], labels: { header: 60, footer: 60, buttonText: 20 } },
};

const translations = new Map(); // `${language}\u0000${text}` -> translated text (insertion order = eviction order)
const recipients = new Map(); // recipient id -> { user, at }

function wordsOf(paragraph) {
  const lowered = String(paragraph)
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`*_~>#[\]()/]/g, ' ')
    .toLowerCase()
    .replace(/[’]/g, "'");
  return lowered.match(/[a-zà-ÿ']+/g) || [];
}

function paragraphLooksEnglish(paragraph) {
  const words = wordsOf(paragraph).filter((w) => !COMMAND_WORDS.includes(w));
  if (words.length < MIN_WORDS) return false;
  const hits = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  return hits >= MIN_ENGLISH_HITS && hits / words.length >= ENGLISH_RATIO;
}

const paragraphsOf = (text) => text.split(/\n\s*\n|\n(?=\s*\d+[.)️⃣])/);

/**
 * @param {string} text
 * @returns {boolean} true when any paragraph of the text reads as English
 */
function looksEnglish(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  return paragraphsOf(text).some(paragraphLooksEnglish);
}

// Languages written in a non-Latin script. For these, a paragraph that is
// mostly Latin letters is a leak even with few English function words
// ("🔄 Step 2/5: Analyzing your teaching using research-based pedagogical
// frameworks..." has one), which the stopword count alone misses.
const NON_LATIN_SCRIPT_LANGUAGES = new Set([
  'hi', 'bn', 'mr', 'te', 'ta-IN', 'ta-LK', 'kn', 'ur', 'ar', 'pa-PK', 'sd-PK', 'ps-PK', 'bal-PK',
]);
const LATIN_LETTER = /[A-Za-z]/g;
const ANY_LETTER = /\p{L}/gu;

function paragraphIsMostlyLatin(paragraph) {
  const words = wordsOf(paragraph).filter((w) => !COMMAND_WORDS.includes(w));
  if (words.length < MIN_WORDS) return false;
  const stripped = String(paragraph).replace(/https?:\/\/\S+/g, ' ');
  const latin = (stripped.match(LATIN_LETTER) || []).length;
  const letters = (stripped.match(ANY_LETTER) || []).length;
  return letters > 0 && latin / letters >= 0.5;
}

/**
 * Whether text bound for a teacher in `language` needs translating: it reads
 * as English, or (for a non-Latin-script language) a paragraph is mostly
 * Latin letters.
 */
function needsTranslation(text, language) {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (looksEnglish(text)) return true;
  return NON_LATIN_SCRIPT_LANGUAGES.has(language) && paragraphsOf(text).some(paragraphIsMostlyLatin);
}

/**
 * The language to translate English into for this teacher, or null to leave
 * their messages alone.
 *
 * @param {{ preferred_language?: string, language_locked?: boolean } | null} user
 * @returns {string|null}
 */
function targetLanguageFor(user) {
  const language = user && user.preferred_language;
  if (!language || String(language).toLowerCase().startsWith('en') || !LANGUAGES[language]) return null;
  const isTheirs = user.language_locked === true || !isAutoDetectEnabled();
  return isTheirs ? language : null;
}

async function lookupRecipient(to) {
  const cached = recipients.get(to);
  if (cached && Date.now() - cached.at < RECIPIENT_TTL_MS) return cached.user;
  // eslint-disable-next-line global-require -- lazy: keeps the DB client off this module's load path
  const supabase = require('../../config/supabase');
  const { data, error } = await supabase
    .from('users')
    .select('preferred_language, language_locked')
    .eq('phone_number', to)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  recipients.set(to, { user: data || null, at: Date.now() });
  return data || null;
}

function systemPrompt(language) {
  const entry = LANGUAGES[language];
  const name = entry ? `${entry.english} (${entry.native})` : language;
  return [
    `You translate chat messages that a teaching assistant sends to a teacher into ${name}, written in its usual script.`,
    `Translate every English part. Leave any part already in ${name} and in its usual script exactly as it is.`,
    `Rewrite any ${name} written in another script (for example in Latin letters, "aap kaise hain") into its usual script.`,
    'Keep the formatting exactly: line breaks, emojis, *bold* and _italic_ markers, numbered options, numbers, '
      + 'dates, names, URLs and file names.',
    `Keep these command words in English, unchanged: ${COMMAND_WORDS.join(', ')}.`,
    'Speak to the teacher warmly, simply and respectfully. Reply with the translated message only.',
  ].join('\n');
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`translation timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function translate(text, language, extraInstruction = null) {
  // eslint-disable-next-line global-require -- lazy: the client is only needed when a leak is caught
  const { getClient } = require('../llm-client');
  const response = await withTimeout(getClient().chat.completions.create({
    model: process.env.LANGUAGE_GUARD_MODEL || DEFAULT_MODEL,
    temperature: 0,
    max_tokens: Math.min(MAX_TRANSLATION_TOKENS, Math.ceil(text.length / 2) + 200),
    messages: [
      { role: 'system', content: extraInstruction ? `${systemPrompt(language)}\n${extraInstruction}` : systemPrompt(language) },
      { role: 'user', content: text },
    ],
  }), TRANSLATE_TIMEOUT_MS);
  const out = response?.choices?.[0]?.message?.content;
  return typeof out === 'string' && out.trim() ? out.trim() : null;
}

function remember(key, translated) {
  if (translations.size >= CACHE_LIMIT) translations.delete(translations.keys().next().value);
  translations.set(key, translated);
}

// The message text itself is never logged: only enough to find the source.
function logLeak(text, language, outcome) {
  logToFile('🌐 language.leak — English outbound text caught', {
    event: 'language.leak', language, outcome, length: text.length,
  });
}

/**
 * The text to actually send to `to`: unchanged, or translated into their
 * chosen language when it reads as English. Never throws.
 *
 * @param {string} to - Recipient identifier (phone number or "<prefix>:<id>")
 * @param {*} text - Outbound message text or caption; non-strings pass through
 * @returns {Promise<*>}
 */
async function ensureFor(to, text) {
  try {
    if (!overrides.isEnabled(GUARD_FEATURE_ID) || !to || typeof text !== 'string' || !/[A-Za-z]{2,}/.test(text)) return text;
    const language = targetLanguageFor(await lookupRecipient(to));
    if (!language || !needsTranslation(text, language)) return text;

    const key = `${language}\u0000${text}`;
    if (translations.has(key)) return translations.get(key);
    const translated = await translate(text, language);
    if (!translated) {
      logLeak(text, language, 'empty_translation');
      return text;
    }
    remember(key, translated);
    logLeak(text, language, 'translated');
    return translated;
  } catch (error) {
    logToFile('🌐 language.leak — translation failed, sent as is', { event: 'language.leak', outcome: 'failed', error: error.message });
    return text;
  }
}

/**
 * The arguments a send method should actually be called with: the same array
 * when the method carries no teacher-facing text, otherwise a copy with that
 * text guarded. Never throws.
 *
 * @param {string} method - The messaging driver method name
 * @param {Array} args - Its arguments, recipient first
 * @returns {Promise<Array>}
 */
async function guardSendArgs(method, args) {
  const spec = TEXT_ARGS[method];
  if (spec === undefined || !Array.isArray(args)) return args;
  const to = args[0];

  if (typeof spec === 'number') {
    if (typeof args[spec] !== 'string') return args;
    const next = [...args];
    next[spec] = await ensureFor(to, args[spec]);
    return next;
  }

  const options = args[spec.arg];
  if (!options || typeof options !== 'object') return args;
  const textKeys = (spec.keys || []).filter((key) => typeof options[key] === 'string');
  const labelKeys = Object.keys(spec.labels || {}).filter((key) => typeof options[key] === 'string' && options[key].trim());
  // Button titles still written in Latin script ("Yes, Analyze"); titles a
  // caller already translated (onboarding's home buttons) are left alone.
  const englishButtons = spec.buttons && Array.isArray(options.buttons)
    && options.buttons.some((b) => typeof b?.title === 'string' && /[A-Za-z]{2,}/.test(b.title));
  if (textKeys.length === 0 && labelKeys.length === 0 && !englishButtons) return args;

  const guarded = { ...options };
  for (const key of textKeys) {
    guarded[key] = await ensureFor(to, options[key]);
  }
  for (const key of labelKeys) {
    [guarded[key]] = await translateLabelsFor(to, [options[key]], spec.labels[key]);
  }
  if (englishButtons) {
    const titles = await translateLabelsFor(to, options.buttons.map((b) => b.title), MAX_LABEL_CHARS);
    guarded.buttons = options.buttons.map((b, i) => ({ ...b, title: titles[i] }));
  }
  const next = [...args];
  next[spec.arg] = guarded;
  return next;
}

const MAX_LABEL_CHARS = 20; // WhatsApp's button title limit

/**
 * Short button labels in the recipient's chosen language. Labels are too short
 * for the English detector, so for a teacher with a chosen non-English
 * language they are translated outright (one call for the whole set, cached).
 * Returns the labels unchanged for everyone else and on any failure.
 *
 * @param {string} to - Recipient identifier
 * @param {string[]} labels - English labels, emojis allowed
 * @param {number} [maxChars] - Length cap per label (WhatsApp: 20 for a button, 24 for a list row title)
 * @returns {Promise<string[]>}
 */
async function translateLabelsFor(to, labels, maxChars = MAX_LABEL_CHARS) {
  try {
    if (!overrides.isEnabled(GUARD_FEATURE_ID) || !to || !Array.isArray(labels) || labels.length === 0) return labels;
    const language = targetLanguageFor(await lookupRecipient(to));
    if (!language) return labels;

    const key = `${language}\u0001${maxChars}\u0001${labels.join('\u0002')}`;
    if (translations.has(key)) return translations.get(key);
    const raw = await translate(
      labels.join('\n'),
      language,
      `The message is a list of ${labels.length} button labels, one per line. Translate each line on its own, `
        + `keep each under ${maxChars} characters and its emoji, and return exactly ${labels.length} lines in the same order.`
    );
    const lines = String(raw || '').split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length !== labels.length) return labels;
    const translated = lines.map((line) => line.slice(0, maxChars));
    remember(key, translated);
    return translated;
  } catch (error) {
    logToFile('🌐 language guard: button labels left as written', { error: error.message });
    return labels;
  }
}

/**
 * A WhatsApp list message's `interactive` object in the recipient's chosen
 * language: body text through ensureFor, and the short strings (header,
 * footer, button, section and row titles, row descriptions) as labels within
 * WhatsApp's length caps. For lists a driver builds itself (the feature menu),
 * which never pass the messaging router. Unchanged for everyone else.
 *
 * @param {string} to - Recipient identifier
 * @param {object} interactive - The `interactive` field of a list payload
 * @returns {Promise<object>}
 */
async function localizeInteractiveList(to, interactive) {
  try {
    if (!interactive || typeof interactive !== 'object' || !overrides.isEnabled(GUARD_FEATURE_ID)) return interactive;
    if (!targetLanguageFor(await lookupRecipient(to))) return interactive;

    const out = JSON.parse(JSON.stringify(interactive));
    if (out.body?.text) out.body.text = await ensureFor(to, out.body.text);
    const short = [];
    if (out.header?.text) short.push(['header', out.header.text]);
    if (out.footer?.text) short.push(['footer', out.footer.text]);
    if (out.action?.button) short.push(['button', out.action.button]);
    if (short.length) {
      const translated = await translateLabelsFor(to, short.map(([, text]) => text), 60);
      short.forEach(([field], i) => {
        if (field === 'header') out.header.text = translated[i];
        else if (field === 'footer') out.footer.text = translated[i];
        else out.action.button = translated[i].slice(0, MAX_LABEL_CHARS);
      });
    }
    for (const section of out.action?.sections || []) {
      const rows = section.rows || [];
      const titles = await translateLabelsFor(to, [section.title || '', ...rows.map((r) => r.title)].filter(Boolean), 24);
      let i = 0;
      if (section.title) section.title = titles[i++];
      rows.forEach((row) => { row.title = titles[i++]; });
      const described = rows.filter((row) => row.description);
      if (described.length) {
        const descriptions = await translateLabelsFor(to, described.map((row) => row.description), 72);
        described.forEach((row, j) => { row.description = descriptions[j]; });
      }
    }
    return out;
  } catch (error) {
    logToFile('🌐 language guard: list left as written', { error: error.message });
    return interactive;
  }
}

/** Drop a cached recipient language (call after their language changes). */
function forget(to) {
  recipients.delete(to);
}

module.exports = {
  needsTranslation,
  ensureFor,
  translateLabelsFor,
  localizeInteractiveList,
  guardSendArgs,
  looksEnglish,
  targetLanguageFor,
  forget,
  GUARDED_METHODS: Object.freeze(Object.keys(TEXT_ARGS)),
  _clearCache: () => { translations.clear(); recipients.clear(); },
};
