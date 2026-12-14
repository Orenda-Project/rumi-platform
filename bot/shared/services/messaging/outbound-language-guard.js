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
// a positional argument (0 is the recipient); { arg, key } is a field of an
// options object. Short button titles are left alone: they rarely read as
// English to the detector and WhatsApp caps them at 20 characters.
const TEXT_ARGS = {
  sendMessage: 1,
  sendDocument: 3,
  sendImage: 2,
  sendVideo: 3,
  sendInteractiveButtons: { arg: 1, key: 'body' },
  sendInteractiveMessage: { arg: 1, key: 'body' },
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

/**
 * @param {string} text
 * @returns {boolean} true when any paragraph of the text reads as English
 */
function looksEnglish(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  return text.split(/\n\s*\n|\n(?=\s*\d+[.)️⃣])/).some(paragraphLooksEnglish);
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
    `Translate every English part. Leave any part already in ${name} exactly as it is.`,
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
    if (!overrides.isEnabled(GUARD_FEATURE_ID) || !to || !looksEnglish(text)) return text;
    const language = targetLanguageFor(await lookupRecipient(to));
    if (!language) return text;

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
  if (!options || typeof options !== 'object' || typeof options[spec.key] !== 'string') return args;
  const next = [...args];
  next[spec.arg] = { ...options, [spec.key]: await ensureFor(to, options[spec.key]) };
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
 * @returns {Promise<string[]>}
 */
async function translateLabelsFor(to, labels) {
  try {
    if (!overrides.isEnabled(GUARD_FEATURE_ID) || !to || !Array.isArray(labels) || labels.length === 0) return labels;
    const language = targetLanguageFor(await lookupRecipient(to));
    if (!language) return labels;

    const key = `${language}\u0001${labels.join('\u0002')}`;
    if (translations.has(key)) return translations.get(key);
    const raw = await translate(
      labels.join('\n'),
      language,
      `The message is a list of ${labels.length} button labels, one per line. Translate each line on its own, `
        + `keep each under ${MAX_LABEL_CHARS} characters and its emoji, and return exactly ${labels.length} lines in the same order.`
    );
    const lines = String(raw || '').split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length !== labels.length) return labels;
    const translated = lines.map((line) => line.slice(0, MAX_LABEL_CHARS));
    remember(key, translated);
    return translated;
  } catch (error) {
    logToFile('🌐 language guard: button labels left as written', { error: error.message });
    return labels;
  }
}

/** Drop a cached recipient language (call after their language changes). */
function forget(to) {
  recipients.delete(to);
}

module.exports = {
  ensureFor,
  translateLabelsFor,
  guardSendArgs,
  looksEnglish,
  targetLanguageFor,
  forget,
  GUARDED_METHODS: Object.freeze(Object.keys(TEXT_ARGS)),
  _clearCache: () => { translations.clear(); recipients.clear(); },
};
