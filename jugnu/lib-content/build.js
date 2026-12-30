'use strict';
/**
 * Turns the editable test content (jugnu/content/) into the files the child's page loads.
 *
 *   build()  → { files, missing, texts, summary }   nothing is written; build-test.js writes or compares
 *
 * In:  content/tasks.json                    the task list: how each task runs and the words Jugnu says
 *      content/<items_folder>/*.json         the items: letters, words, stories, numbers, sums
 *      public/sa/v<n>/<lang>/<key>.mp3       Jugnu's recorded clips (a line with no clip is left to the phone's voice)
 * Out: public/sa/batteries/<id>.<lang>.json  one test file per language Jugnu speaks
 *      public/sa/clips.lock.json             a fingerprint of every clip, read by the page's offline copy
 *      public/sa/timings.index.json          which clips have a word-timing file beside them
 *      content/clips-missing.json            every line that has no recorded clip, with the file name it would take
 *
 * A clip's file name is the first 12 characters of sha1("<lang>|<text>"), so the same words always map to the same
 * file. A test file names a clip only when the file exists: the page waits for every clip a test file names before it
 * calls the phone ready, so naming a clip that is not there would hold every child up.
 *
 * No dependencies. The result is checked with the page's own rules (public/sa/sa-core.js) before anything is returned.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const JUGNU = path.join(__dirname, '..');
const CONTENT = path.join(JUGNU, 'content');
const SA = path.join(JUGNU, 'public', 'sa');
const LANGS = ['en', 'ur'];
const SCRIPT_ORDER = ['intro', 'demo', 'practice_intro', 'practice_right', 'practice_wrong', 'test_intro', 'begin', 'replay', 'time_up', 'early_stop', 'after', 'hand_back'];
// The page computes this name for a clip it keeps ("dashboard" + the address it was fetched from); see sw.js lockPath.
const LOCK_PREFIX = 'dashboard/sa/';
const DEFAULT_SESSION = 'sa-session-v39';
const URDU_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_SCRIPT = /[\u0600-\u06FF]/;
// What may stand at either end of a word in a story without being part of the word.
const EDGE = '.,!?;:"\'()\\[\\]«»“”‘’۔،؟؛…-';
const EDGE_RX = new RegExp('^[' + EDGE + ']+|[' + EDGE + ']+$', 'g');
const SENTENCE_END = /[.!?۔؟]["'”’»)]*$/;

/** A problem in the content, in words the person who edits the content can act on. */
class ContentError extends Error {
  constructor(problems) {
    const list = Array.isArray(problems) ? problems : [problems];
    super(list.length === 1 ? list[0] : `${list.length} problems in the test content:\n  - ${list.join('\n  - ')}`);
    this.name = 'ContentError';
    this.problems = list;
  }
}

const rel = (file) => path.relative(path.join(JUGNU, '..'), file).split(path.sep).join('/');
const urduDigits = (s) => String(s).replace(/[0-9]/g, (d) => URDU_DIGITS[Number(d)]);
const clipKey = (lang, text) => crypto.createHash('sha1').update(`${lang}|${text}`).digest('hex').slice(0, 12);
const pad = (n, w) => String(n).padStart(w, '0');
const isText = (x) => typeof x === 'string' && x.trim().length > 0;
const isWhole = (x) => typeof x === 'number' && Number.isInteger(x) && x >= 0;

/** Reads a JSON file; a mistake in the file is reported with its line. */
function readJson(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { throw new ContentError(`${rel(file)} is missing.`); }
  try { return JSON.parse(raw); } catch (e) {
    const at = /position (\d+)/.exec(String(e.message));
    const line = at ? raw.slice(0, Number(at[1])).split('\n').length : null;
    throw new ContentError(`${rel(file)} is not valid JSON${line ? ` (near line ${line})` : ''}: ${e.message}. Look for a missing comma, quote or bracket there.`);
  }
}

/** "a b c" or ["a", "b"] or a list of such rows → one flat list of items. */
function cells(rows) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : [rows]) {
    if (Array.isArray(row)) out.push(...row.map((x) => String(x).trim()));
    else if (typeof row === 'string') out.push(...row.trim().split(/\s+/));
    else out.push('');
  }
  return out;
}

/** The sentences of a story, each with its words as the child sees them and as they are matched. */
function sentencesOf(text) {
  const tokens = String(text).trim().split(/\s+/).filter(Boolean);
  const out = [];
  let cur = [];
  for (const tok of tokens) {
    cur.push(tok);
    if (SENTENCE_END.test(tok)) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out;
}

/** "3 + 4" / "9 - 2" → { a, b, op, answer }, or null. */
function parseSum(s) {
  const m = /^\s*(\d+)\s*([+\-−–])\s*(\d+)\s*=?\s*$/.exec(String(s));
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[3]);
  const op = m[2] === '+' ? '+' : '-';
  return { a, b, op, answer: op === '+' ? a + b : a - b };
}

function build(opts = {}) {
  const contentDir = opts.contentDir || CONTENT;
  const saDir = opts.saDir || SA;
  const problems = [];
  const bad = (msg) => { problems.push(msg); };

  const spec = readJson(path.join(contentDir, 'tasks.json'));
  const folder = spec.items_folder || 'starter';
  const sets = Array.isArray(spec.voice_sets) && spec.voice_sets.length ? spec.voice_sets : ['v4', 'v5'];
  // A letter's SOUND and its NAME can be the same written text ("a"), so the sounds have a folder of their own.
  const soundSets = Array.isArray(spec.sound_sets) && spec.sound_sets.length ? spec.sound_sets : ['v5'];
  const itemFiles = {};
  const itemsOf = (file) => {
    if (!itemFiles[file]) itemFiles[file] = readJson(path.join(contentDir, folder, file));
    return itemFiles[file];
  };
  /** "reading.en.json > story > questions" → that part of that file. */
  function part(task) {
    const where = String(task.items_from || '').split('>').map((x) => x.trim()).filter(Boolean);
    if (where.length < 2) { bad(`task ${task.id}: items_from must name a file and a section, like "maths.json > numbers".`); return null; }
    let at = itemsOf(where[0]);
    for (const k of where.slice(1)) {
      at = at == null ? undefined : at[k];
      if (at === undefined) { bad(`task ${task.id}: ${folder}/${where[0]} has no section "${where.slice(1).join(' > ')}".`); return null; }
    }
    return at;
  }

  // ---------- clips ----------
  const missing = new Map(); // "<lang>|<key>" → the entry for clips-missing.json
  const texts = []; // every line Jugnu says, for --texts
  /** The clip for these words if a recording exists, else null (and the line is noted as having none). */
  function clipFor(lang, text, use, from) {
    const key = clipKey(lang, text);
    let found = null;
    for (const set of from || sets) {
      if (fs.existsSync(path.join(saDir, set, lang, `${key}.mp3`))) { found = `sa/${set}/${lang}/${key}.mp3`; break; }
    }
    texts.push({ lang, text, key, clip: found, task: use.task || null, use: use.what });
    if (!found) {
      const id = `${lang}|${key}`;
      const had = missing.get(id);
      if (had) { if (use.task && !had.tasks.includes(use.task)) had.tasks.push(use.task); if (use.must) had.needed = 'yes'; } else {
        missing.set(id, { lang, text, key, file: `${(from || sets)[0]}/${lang}/${key}.mp3`, tasks: use.task ? [use.task] : [], used_for: use.what, needed: use.must ? 'yes' : 'no' });
      }
    }
    return found;
  }
  /** { text, audio } for a line Jugnu says; audio only when its clip exists. */
  function said(lang, text, use, extra) {
    const clip = clipFor(lang, text, use);
    return { text, ...(clip ? { audio: clip } : {}), ...(extra || {}) };
  }
  /** One of the two-language lines of tasks.json, in the language Jugnu speaks. */
  function words(obj, lang, what) {
    if (!obj || !isText(obj[lang])) { bad(`${what} has no ${lang === 'ur' ? 'Urdu' : 'English'} words in tasks.json.`); return ''; }
    return obj[lang];
  }
  const fill = (template, values, lang) => String(template).replace(/\{(\w+)\}/g, (_, k) => (lang === 'ur' ? urduDigits(values[k]) : String(values[k])));
  const numberSaid = (n, lang) => (lang === 'ur' ? urduDigits(n) : String(n));

  // ---------- the checks every list shares ----------
  function listOf(task, sec, name, opt = {}) {
    const raw = sec ? sec[name] : undefined;
    if (raw === undefined || raw === null) {
      if (!opt.optional) bad(`task ${task.id}: the section has no "${name}".`);
      return [];
    }
    const list = opt.flat ? cells(raw) : (Array.isArray(raw) ? raw : [raw]);
    if (!list.length && !opt.optional) bad(`task ${task.id}: "${name}" is empty.`);
    return list;
  }
  const label = (name, i) => (name === 'items' || name === 'rows' ? `item ${i + 1}` : `${name} item ${i + 1}`);

  // ---------- one task ----------
  function taskFor(task, lang) {
    const tl = task.lang || null; // the language of the task's own items (null: maths)
    const sec = part(task);
    const id = task.id;
    const use = (what, must) => ({ task: id, what, must: !!must });
    const itemLine = (name) => words((spec.item_lines || {})[name], lang, `item_lines.${name}`);
    const out = { id, legacy_block: task.legacy_block || null, family: task.family || null, subtask: task.subtask || null, lang: tl, title: task.title, kind: task.kind };

    // Jugnu's lines for this task
    const script = {};
    for (const k of SCRIPT_ORDER) {
      const shared = (task.shared_lines || []).includes(k);
      const own = task.script && task.script[k];
      if (!shared && !own) continue;
      const src = own || (spec.shared_lines || {})[k];
      const line = said(lang, words(src, lang, `task ${id}: the line "${k}"`), use(`Jugnu's line "${k}"`));
      // the shared "your turn" line is said once per test, on the first task that carries it
      if (k === 'test_intro' && shared && !own) line.once = true;
      script[k] = line;
    }
    for (const k of Object.keys(task.script || {})) if (!SCRIPT_ORDER.includes(k)) bad(`task ${id}: the page has no line called "${k}". The names it reads are: ${SCRIPT_ORDER.join(', ')}.`);
    for (const k of task.shared_lines || []) if (!(spec.shared_lines || {})[k]) bad(`task ${id}: shared_lines names "${k}", which is not in tasks.json under shared_lines.`);
    if (!script.intro) bad(`task ${id}: it needs an "intro" line (the instruction Jugnu gives).`);
    out.script = script;
    out.instruction = script.intro ? { text: script.intro.text, ...(script.intro.audio ? { audio: script.intro.audio } : {}) } : null;
    for (const k of ['response', 'present', 'time_limit_s', 'advance_after_s', 'item_timeout_s', 'replay_at_s', 'next_at_s', 'question_timeout_s', 'replay_max', 'soft_cap_s']) {
      if (Object.prototype.hasOwnProperty.call(task, k)) out[k] = task[k];
    }
    if (task.stop) out.stop = { ...task.stop };
    for (const k of ['say_on', 'last_word_tap', 'mercy_after_s', 'silence_stop_s']) if (Object.prototype.hasOwnProperty.call(task, k)) out[k] = task[k];
    const baseN = isWhole(task.base_n) && task.base_n > 0 ? task.base_n : null;
    const past = (i) => (baseN && i >= baseN ? { ext: true } : {});
    const itemId = (i) => `${id}.${pad(i + 1, 2)}`;
    const practiceId = (i) => `${id}.p${i + 1}`;
    if (!sec) { out.items = []; out.practice = []; return out; }

    const sub = task.subtask;
    if (sub === 'letter_name_identification' || sub === 'familiar_word_reading') {
      // read aloud, one at a time: letters (the child says the name) or words
      const letters = sub === 'letter_name_identification';
      const file = itemsOf(String(task.items_from).split('>')[0].trim());
      const names = letters && file.letter_names && typeof file.letter_names === 'object' ? file.letter_names : null;
      const nameOf = (c) => (names ? names[c] : c);
      const list = listOf(task, sec, 'rows', { flat: true });
      list.forEach((c, i) => {
        if (!isText(c)) bad(`task ${id}: ${label('rows', i)} has no text.`);
        else if (letters && names && !isText(names[c])) bad(`task ${id}: ${label('rows', i)} is "${c}", but letter_names in the same file gives no name for it.`);
      });
      if (!letters) {
        const seen = new Map();
        list.forEach((w, i) => { if (seen.has(w)) bad(`task ${id}: the word "${w}" is there twice (items ${seen.get(w) + 1} and ${i + 1}). Each word should come once.`); else seen.set(w, i); });
      }
      out.grid = list.slice();
      out.direction = task.direction || (tl === 'ur' ? 'rtl' : 'ltr');
      out.items = list.map((c, i) => ({ id: itemId(i), show: c, target: c, answer: nameOf(c), ...past(i) }));
      const shown = [];
      if (isText(sec.example)) shown.push({ c: sec.example.trim(), role: 'example' });
      for (const c of listOf(task, sec, 'practice', { optional: true, flat: true })) shown.push({ c, role: 'practice' });
      out.practice = shown.map((p, i) => {
        if (!isText(p.c)) bad(`task ${id}: practice item ${i + 1} has no text.`);
        if (letters && names && !isText(names[p.c])) bad(`task ${id}: the practice letter "${p.c}" has no name under letter_names in the same file.`);
        const spoken = nameOf(p.c) || p.c;
        return {
          id: practiceId(i), role: p.role, show: p.c, target: p.c, answer: spoken,
          model: [
            said(lang, itemLine(letters ? 'letter_name_is' : 'word_is'), use('practice: the words before the answer'), { lang }),
            said(tl, spoken, use(letters ? 'practice: the letter\'s name, said as the example' : 'practice: the word, said as the example'), { lang: tl }),
          ],
        };
      });
    } else if (sub === 'letter_sound_identification') {
      // listen and tap: the sound is a recorded clip or nothing
      const one = (it, where, role) => {
        const at = `task ${id}: ${where}`;
        if (!it || typeof it !== 'object') { bad(`${at} is not written as { "letter", "sound", "choices" }.`); return null; }
        const options = cells(it.choices || []);
        if (!isText(it.letter)) bad(`${at} has no letter.`);
        if (!isText(it.sound)) bad(`${at} has no sound.`);
        if (options.length < 2) bad(`${at} needs at least two choices.`);
        if (isText(it.letter) && !options.includes(it.letter)) bad(`${at}: the letter "${it.letter}" is not among its choices (${options.join(' ')}).`);
        if (new Set(options).size !== options.length) bad(`${at}: a choice is there twice (${options.join(' ')}).`);
        const clip = isText(it.sound) ? clipFor(tl, it.sound, use('the sound the child must pick (recorded clip only)', true), soundSets) : null;
        if (isText(it.sound) && !clip) bad(`${at}: the sound "${it.sound}" has no recorded clip, and this task plays recorded sounds only. Use a sound that has one, or add ${soundSets[0]}/${tl}/${clipKey(tl, it.sound)}.mp3 under jugnu/public/sa/.`);
        const o = { show: it.letter, target: it.letter, options, prompt_text: it.sound, ...(clip ? { prompt_audio: clip } : {}) };
        if (role) {
          const model = () => [
            said(lang, itemLine('letter_sound_is'), use('practice: the words before the answer'), { lang }),
            { text: it.sound, ...(clip ? { audio: clip } : {}), lang: tl },
          ];
          o.role = role;
          o.model = model();
          o.feedback = { wrong: model() };
        }
        return o;
      };
      out.direction = task.direction || (tl === 'ur' ? 'rtl' : 'ltr');
      out.items = listOf(task, sec, 'items').map((it, i) => ({ id: itemId(i), ...(one(it, label('items', i), null) || {}) }));
      const shown = [];
      if (sec.example) shown.push({ it: sec.example, role: 'example' });
      for (const it of listOf(task, sec, 'practice', { optional: true })) shown.push({ it, role: 'practice' });
      out.practice = shown.map((p, i) => ({ id: practiceId(i), ...(one(p.it, p.role === 'example' ? 'the example' : `practice item ${i + (sec.example ? 0 : 1)}`, p.role) || {}) }));
    } else if (sub === 'oral_reading_fluency') {
      if (!isText(sec.text)) { bad(`task ${id}: the story has no text.`); out.items = []; out.practice = []; return out; }
      const sentences = sentencesOf(sec.text);
      const lines = [];
      const items = [];
      sentences.forEach((toks, s) => {
        const from = items.length;
        toks.forEach((tok) => {
          const target = tok.replace(EDGE_RX, '');
          if (!target) bad(`task ${id}: the story has a mark standing alone ("${tok}"). Put it next to a word.`);
          items.push({ id: `${id}.${pad(items.length + 1, 3)}`, target: target || tok, line: s + 1, text: tok });
        });
        lines.push({ n: s + 1, from, to: items.length - 1 });
      });
      if (sentences.length < 2) bad(`task ${id}: the story should have several sentences, each ending with a full stop${tl === 'ur' ? ' (۔)' : ''}.`);
      const rule = out.stop || {};
      out.stop = { first_line_n: sentences[0].length, first_line_min_correct: rule.first_sentence_min_correct || 1 };
      out.passage = { text: sentences.map((t) => t.join(' ')).join(' '), lines, direction: tl === 'ur' ? 'rtl' : 'ltr', print_lines: sentences.map((t) => t.join(' ')) };
      out.items = items;
      out.practice = [];
    } else if (sub === 'reading_comprehension') {
      const storyTask = (task.depends_on && task.depends_on.task) || id;
      const file = itemsOf(String(task.items_from).split('>')[0].trim());
      const story = file.story || {};
      const sentences = isText(story.text) ? sentencesOf(story.text) : [];
      const through = (n) => sentences.slice(0, n).reduce((sum, t) => sum + t.length, 0);
      const list = Array.isArray(sec) ? sec : [];
      if (!list.length) bad(`task ${id}: the story has no questions.`);
      out.items = list.map((q, i) => {
        const at = `task ${id}: question ${i + 1}`;
        if (!q || !isText(q.ask)) { bad(`${at} has no text (the "ask" line).`); return { id: `${storyTask}.q${i + 1}` }; }
        const accept = Array.isArray(q.accept) ? q.accept.filter(isText) : [];
        if (!accept.length) bad(`${at} ("${q.ask}") has no accepted answer. Give at least one under "accept".`);
        const n = q.answer_is_in_sentence;
        if (!(isWhole(n) && n >= 1 && n <= sentences.length)) bad(`${at} ("${q.ask}"): answer_is_in_sentence must be a sentence number from 1 to ${sentences.length}.`);
        return {
          id: `${storyTask}.q${i + 1}`,
          prompt: said(tl, q.ask, use('a story question (also written on the screen)')),
          needs_line: n,
          accept,
          reject: Array.isArray(q.reject) ? q.reject.filter(isText) : [],
          rubric: isText(q.marking_note) ? q.marking_note : null,
          accept_rule: 'same meaning, either language',
          gate: { read_past: null, min_words: n > 1 ? through(n) : 1 },
        };
      });
      out.practice = [];
    } else if (sub === 'number_identification') {
      const num = (n, at) => { if (!isWhole(n)) bad(`task ${id}: ${at} must be a whole number written with digits (it is ${JSON.stringify(n)}).`); return n; };
      const list = listOf(task, sec, 'items');
      const seen = new Set();
      list.forEach((n, i) => { if (seen.has(n)) bad(`task ${id}: the number ${n} is there twice (item ${i + 1}).`); seen.add(n); });
      out.items = list.map((n, i) => ({ id: itemId(i), show: String(num(n, label('items', i))), target: n, answer: n, ...past(i) }));
      out.practice = listOf(task, sec, 'practice', { optional: true }).map((n, i) => ({
        id: practiceId(i), role: 'practice', show: String(num(n, `practice item ${i + 1}`)), target: n, answer: n,
        model: [
          said(lang, itemLine('number_is'), use('practice: the words before the answer'), { lang }),
          said(lang, numberSaid(n, lang), use('practice: the number, said as the example'), { lang }),
        ],
      }));
    } else if (sub === 'quantity_discrimination') {
      const one = (pair, at) => {
        if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(isWhole)) { bad(`task ${id}: ${at} must be two whole numbers, like [4, 9].`); return null; }
        if (pair[0] === pair[1]) { bad(`task ${id}: ${at} shows the same number twice (${pair[0]}); one must be bigger.`); return null; }
        return { target: Math.max(pair[0], pair[1]), options: pair.slice() };
      };
      out.items = listOf(task, sec, 'items').map((p, i) => ({ id: itemId(i), ...(one(p, label('items', i)) || {}) }));
      out.practice = listOf(task, sec, 'practice', { optional: true }).map((p, i) => {
        const o = one(p, `practice item ${i + 1}`) || { target: 0 };
        return { id: practiceId(i), ...o, feedback: {
          correct: said(lang, fill(itemLine('right_bigger'), { n: o.target }, lang), use('practice: said after a right answer')),
          wrong: said(lang, fill(itemLine('bigger_is'), { n: o.target }, lang), use('practice: said after a wrong answer')),
        } };
      });
    } else if (sub === 'missing_number') {
      const one = (it, at) => {
        if (!it || !Array.isArray(it.row) || !Array.isArray(it.choices)) { bad(`task ${id}: ${at} must have a "row" and "choices".`); return null; }
        const blank = (x) => x === '_' || x === null || x === '';
        const shown = it.row.map((x) => (blank(x) ? null : x));
        if (shown.filter((x) => x === null).length !== 1) bad(`task ${id}: ${at} must have exactly one empty box, written "_" (the row is ${JSON.stringify(it.row)}).`);
        if (!shown.every((x) => x === null || isWhole(x))) bad(`task ${id}: ${at}: every number in the row must be a whole number written with digits.`);
        if (!isWhole(it.answer)) bad(`task ${id}: ${at} has no answer.`);
        else if (!it.choices.includes(it.answer)) bad(`task ${id}: ${at}: the answer ${it.answer} is not among its choices (${it.choices.join(', ')}).`);
        if (new Set(it.choices).size !== it.choices.length) bad(`task ${id}: ${at}: a choice is there twice (${it.choices.join(', ')}).`);
        if (it.choices.length < 2) bad(`task ${id}: ${at} needs at least two choices.`);
        return { target: it.answer, options: it.choices.slice(), shown };
      };
      out.items = listOf(task, sec, 'items').map((it, i) => ({ id: itemId(i), ...(one(it, label('items', i)) || {}) }));
      out.practice = listOf(task, sec, 'practice', { optional: true }).map((it, i) => {
        const o = one(it, `practice item ${i + 1}`) || { target: 0 };
        return { id: practiceId(i), ...o, feedback: {
          correct: said(lang, fill(itemLine('right_missing'), { n: o.target }, lang), use('practice: said after a right answer')),
          wrong: said(lang, fill(itemLine('missing_is'), { n: o.target }, lang), use('practice: said after a wrong answer')),
        } };
      });
    } else if (/^(addition|subtraction)_level_[12]$/.test(sub || '')) {
      const want = /^addition/.test(sub) ? '+' : '-';
      const one = (s, at) => {
        const p = parseSum(s);
        if (!p) { bad(`task ${id}: ${at} is ${JSON.stringify(s)}; write it like "3 ${want} 2".`); return null; }
        if (p.op !== want) bad(`task ${id}: ${at} is "${s}", but this task is ${want === '+' ? 'addition' : 'subtraction'}.`);
        if (p.answer < 0) bad(`task ${id}: ${at} is "${s}": the answer would be below zero.`);
        const spoken = fill(itemLine(p.op === '+' ? 'plus' : 'minus'), { a: p.a, b: p.b }, lang);
        const clip = clipFor(lang, spoken, use('a sum, said when the child taps the replay button (it is also shown)'));
        return { target: p.answer, shown: `${p.a} ${p.op} ${p.b} =`, say: spoken, clip };
      };
      const finish = (o) => { const { clip, ...rest } = o; return { ...rest, ...(clip ? { prompt_audio: clip } : {}) }; };
      const seen = new Set();
      out.items = listOf(task, sec, 'items').map((s, i) => {
        const o = one(s, label('items', i));
        if (o && seen.has(o.shown)) bad(`task ${id}: the sum "${o.shown}" is there twice (item ${i + 1}).`);
        if (o) seen.add(o.shown);
        return { id: itemId(i), ...(o ? finish(o) : {}) };
      });
      out.practice = listOf(task, sec, 'practice', { optional: true }).map((s, i) => {
        const o = one(s, `practice item ${i + 1}`) || { target: 0, clip: null };
        const { clip, ...rest } = o;
        return { id: practiceId(i), ...rest, feedback: {
          correct: said(lang, fill(itemLine('right_answer'), { n: o.target }, lang), use('practice: said after a right answer')),
          wrong: said(lang, fill(itemLine('answer_is'), { n: o.target }, lang), use('practice: said after a wrong answer')),
        }, ...(clip ? { prompt_audio: clip } : {}) };
      });
    } else if (sub === 'word_problems') {
      const one = (it, at) => {
        if (!it || typeof it !== 'object') { bad(`task ${id}: ${at} must have the problem in each language and an "answer".`); return null; }
        for (const l of LANGS) if (!isText(it[l])) bad(`task ${id}: ${at} has no ${l === 'ur' ? 'Urdu' : 'English'} text ("${l}").`);
        if (!isWhole(it.answer)) bad(`task ${id}: ${at} has no answer (a whole number).`);
        // Urdu is spoken with Urdu digits, so the phone's voice (and a recorded clip) says the number in Urdu
        const text = lang === 'ur' ? urduDigits(it[lang] || '') : String(it[lang] || '');
        return { target: it.answer, prompt: said(lang, text, use('a word problem (the words are NOT on the screen: without a voice the child hears nothing)', true)) };
      };
      out.items = listOf(task, sec, 'items').map((it, i) => ({ id: itemId(i), ...(one(it, label('items', i)) || {}) }));
      out.practice = listOf(task, sec, 'practice', { optional: true }).map((it, i) => {
        const o = one(it, `practice item ${i + 1}`) || { target: 0 };
        return { id: practiceId(i), ...o, feedback: {
          correct: said(lang, fill(itemLine('right_answer'), { n: o.target }, lang), use('practice: said after a right answer')),
          wrong: said(lang, fill(itemLine('answer_is'), { n: o.target }, lang), use('practice: said after a wrong answer')),
        } };
      });
    } else {
      bad(`task ${id}: the builder does not know the kind of task "${sub}". It knows: letter_name_identification, letter_sound_identification, familiar_word_reading, oral_reading_fluency, reading_comprehension, number_identification, quantity_discrimination, missing_number, addition_level_1/2, subtraction_level_1/2, word_problems.`);
      out.items = [];
      out.practice = [];
    }
    if (task.depends_on) out.depends_on = { ...task.depends_on };
    if (baseN) out.base_n = baseN;
    return out;
  }

  // ---------- one test file ----------
  function batteryFor(lang) {
    const test = spec.test || {};
    const tasks = (spec.tasks || []).map((t) => taskFor(t, lang));
    const ids = tasks.map((t) => t.id);
    const blocks = {};
    const blockNames = {};
    for (const [b, def] of Object.entries(spec.blocks || {})) {
      blocks[b] = (def.tasks || []).slice();
      blockNames[b] = def.name;
      if (!/^B[1-9]$/.test(b)) bad(`block "${b}": the page only opens blocks called B1 to B9 (and "full").`);
      if (!def.name || !isText(def.name.en) || !isText(def.name.ur)) bad(`block ${b}: it needs a name in English and in Urdu.`);
      for (const id of blocks[b]) if (!ids.includes(id)) bad(`block ${b} lists the task "${id}", which is not in the task list.`);
    }
    const lines = {};
    for (const [k, v] of Object.entries(spec.lines || {})) lines[k] = said(lang, words(v, lang, `the line "${k}"`), { task: null, what: `Jugnu's line "${k}"` });
    const check = ((spec.sound_check || {}).words || []).map((w) => {
      const audio = {};
      for (const l of LANGS) { const c = isText(w[l]) ? clipFor(l, w[l], { task: null, what: 'sound check: the word Jugnu says' }) : null; if (c) audio[l] = c; }
      return { pic: w.pic, en: w.en, ur: w.ur, ...(Object.keys(audio).length ? { audio } : {}) };
    });
    return {
      about: 'Starter test, built by jugnu/build-test.js from jugnu/content. Do not edit by hand. Not piloted or equated: for trying the tool, not for reporting children\'s levels. The Urdu items were drafted with AI assistance and need a native reader\'s review before real use.',
      battery_id: `${test.id}.${lang}`, version: test.version, form: test.form, lang, surface: test.surface, grades: test.grades, set: test.set,
      full: ids, blocks, block_names: blockNames, check_words: check, lines, tasks, ui: { ...(spec.ui || {}) },
    };
  }

  const test = spec.test || {};
  if (!isText(test.id) || !/^sa\.(coach|game)\.[A-Za-z0-9]+(\.[A-Za-z0-9]+)?$/.test(test.id)) bad(`tasks.json: test.id must look like "sa.coach.G3.A" (the page accepts no other shape).`);
  const seenIds = new Set();
  for (const t of spec.tasks || []) {
    if (!isText(t.id)) bad('tasks.json: a task has no id.');
    else if (seenIds.has(t.id)) bad(`tasks.json: the task id "${t.id}" is used twice.`);
    else if (!/^(ur|en|ma)\.[a-z0-9_]+$/.test(t.id)) bad(`task ${t.id}: an id starts with ur. (Urdu), en. (English) or ma. (maths), then small letters, digits or _.`);
    seenIds.add(t.id);
    if (t.depends_on && t.depends_on.task && !(spec.tasks || []).some((x) => x.id === t.depends_on.task)) bad(`task ${t.id}: depends_on names "${t.depends_on.task}", which is not in the task list.`);
  }
  if (!(spec.tasks || []).length) bad('tasks.json: the task list is empty.');

  const batteries = {};
  for (const lang of LANGS) batteries[lang] = batteryFor(lang);
  if (problems.length) throw new ContentError([...new Set(problems)]);

  // the page's own check, last: it is what a phone would refuse
  const core = require('../public/sa/sa-core.js'); // eslint-disable-line global-require
  for (const lang of LANGS) {
    try { core.validate(batteries[lang]); } catch (e) {
      const m = /battery\.tasks\[(\d+)\](?:\.(items|practice)\[(\d+)\])?(?: \(([^)]+)\))?: (.*)$/.exec(String(e.message));
      if (!m) throw new ContentError(`The page would refuse the ${lang} test file: ${e.message}`);
      const t = batteries[lang].tasks[Number(m[1])];
      const where = m[2] ? `${m[2] === 'practice' ? 'practice item' : 'item'} ${Number(m[3]) + 1}` : 'the task';
      throw new ContentError(`task ${t ? t.id : m[1]}: ${where}: the page would refuse it (${m[5]}).`);
    }
  }

  // ---------- the files ----------
  const files = {};
  for (const lang of LANGS) files[`public/sa/batteries/${test.id}.${lang}.json`] = JSON.stringify(batteries[lang]) + '\n';
  files['public/sa/clips.lock.json'] = JSON.stringify(lockOf(saDir), null, 1) + '\n';
  files['public/sa/timings.index.json'] = JSON.stringify(timingsOf(saDir)) + '\n';
  const order = new Map((spec.tasks || []).map((t, i) => [t.id, i]));
  const rank = (m) => (m.tasks.length ? Math.min(...m.tasks.map((t) => (order.has(t) ? order.get(t) : 999))) : -1);
  const list = [...missing.values()].map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i).map((x) => x.m);
  files['content/clips-missing.json'] = JSON.stringify({
    about: [
      'Written by jugnu/build-test.js. Every line of the test that has no recorded clip.',
      'On the child\'s page such a line is said by the phone\'s own voice when the phone has one for the language; otherwise it is silent.',
      'needed "yes": the child cannot do the item without hearing it (the words are not on the screen). needed "no": the words are also on the screen, or the line only supports practice.',
      'To add a recording: save it as an mp3 with the file name given here, under jugnu/public/sa/, and run the builder again.',
    ],
    count: list.length,
    needed_count: list.filter((m) => m.needed === 'yes').length,
    missing: list,
  }, null, 1) + '\n';

  const named = new Set(texts.filter((t) => t.clip).map((t) => t.clip));
  const onDisk = Object.keys(lockOf(saDir).files).filter((p) => /\.mp3$/.test(p)).map((p) => p.slice('dashboard/'.length));
  const summary = {
    tasks: batteries.en.tasks.map((t) => ({ id: t.id, items: t.items.length, practice: t.practice.length })),
    clips_named: named.size,
    clips_on_disk: onDisk.length,
    clips_unused: onDisk.filter((p) => !named.has(p)).sort(),
    missing: list.length,
    missing_needed: list.filter((m) => m.needed === 'yes').length,
  };
  return { files, batteries, missing: list, texts, summary };
}

/** Every clip and timing file under public/sa, by the name the page gives it, with the sha1 of its bytes. */
function lockOf(saDir = SA) {
  const files = {};
  const keep = (r) => /^v\d+\//.test(r) || /\.(mp3|m4a|ogg|webp|png|woff2)$/.test(r);
  const walk = (dir, base) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const d of names) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full, base);
      else if (d.isFile()) {
        const r = path.relative(base, full).split(path.sep).join('/');
        if (keep(r) && !/(^|\/)\./.test(r)) files[LOCK_PREFIX + r] = null;
      }
    }
  };
  walk(saDir, saDir);
  const sorted = {};
  for (const k of Object.keys(files).sort()) sorted[k] = crypto.createHash('sha1').update(fs.readFileSync(path.join(saDir, k.slice(LOCK_PREFIX.length)))).digest('hex');
  return { session: sessionOf(saDir), about: 'jugnu/build-test.js', files: sorted };
}

/** The name of the phone's clip store, as the page's offline worker declares it. */
function sessionOf(saDir = SA) {
  try {
    const m = /^var SESSION = '([^']+)';/m.exec(fs.readFileSync(path.join(saDir, 'sw.js'), 'utf8'));
    if (m) return m[1];
  } catch (_) { /* no worker beside the clips: the name it was built with */ }
  return DEFAULT_SESSION;
}

/** { ur: [keys], en: [keys] }: the v4 clips that have a word-timing file beside them. */
function timingsOf(saDir = SA) {
  const out = {};
  for (const lang of ['ur', 'en']) {
    let names = [];
    try { names = fs.readdirSync(path.join(saDir, 'v4', lang)); } catch (_) { names = []; }
    out[lang] = names.map((n) => /^([0-9a-f]{12})\.json$/.exec(n)).filter(Boolean).map((m) => m[1]).sort();
  }
  return out;
}

module.exports = { build, lockOf, timingsOf, sessionOf, clipKey, urduDigits, sentencesOf, parseSum, cells, ContentError, JUGNU, CONTENT, SA, LANGS, ARABIC_SCRIPT };
