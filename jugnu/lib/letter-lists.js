'use strict';
/**
 * Two changes a test file can be served with in its letter activities, and what the marker needs to follow them. Pure:
 * a test file in, a new one out (never changed in place).
 *
 *   withLetterLists(battery)   The timed letter-name task <lang>.letter_names5 is served as a new task in its place:
 *                              en.letter_names26 (A-Z once each, 13 capital and 13 small, mixed) or ur.letter_names38
 *                              (the 36 plain letters, noon ghunna and do-chashmi he, once each, mixed; no hamza or
 *                              madda form). New ids, so their results never mix with the short lists'; list_version 1
 *                              rides on the task, the phone's result and the marks. The task is the old one's (its
 *                              instruction, script, practice, timing) with the new cards, and repeat 'from_start': the
 *                              page shows every card once, and only when the child reaches the end of the list with
 *                              time left does it go on from the first card again. Each letter is marked once, at its
 *                              first showing (score/timed.js firstPassOf). The old task stays in the file as it is.
 *   letterTaskFor(battery, id) the marker's way to the same task: the new id built from the file's own short task.
 *   withPlainHamza(battery)    In the Urdu letter activities (never the whole-alphabet lists above, which hold no
 *                              hamza form), a single letter waw-hamza (U+0624) is shown as plain waw (U+0648) and
 *                              ye-hamza (U+0626) as plain ye (U+06CC): in the card grid, a card's show and target, a
 *                              tap item's options, and the plain letter's own name and spoken prompt, taken from an
 *                              item of the same task that already asks for it (a letter-name card has no clip; its
 *                              expected name is that item's answer). A changed task carries hamza_plain: true, which
 *                              the page copies onto the result, so the marker marks the letters shown.
 *   plainRecord(record)        the marker's card for such a result: the same swap, the expected names included.
 *   titleFor(id)               the new tasks' title on a results page: the letter-name title.
 *
 * Neither change is applied by this library when a test file is served (the files in this repo are served as they
 * are); a server that wants them calls withLetterLists / withPlainHamza on the file before sending it.
 */

const { UR_LETTER_NAMES } = require('./letter-names');

const LIST_VERSION = 1;
const REPEAT = 'from_start';
const cp = (...xs) => xs.map((x) => String.fromCodePoint(x));

// English: A-Z once, 13 capital and 13 small, with look-alike letters kept apart.
const EN_V1 = Object.freeze('yiEOAuFXGzQwKnbSmpLRjChtdV'.split(''));
// Urdu: alif to bari ye, noon ghunna (U+06BA) and do-chashmi he (U+06BE) included, as code points in card order.
const UR_V1 = Object.freeze(cp(0x0627, 0x062F, 0x067E, 0x062C, 0x062A, 0x06CC, 0x0679, 0x0632, 0x0633, 0x0637, 0x06A9, 0x0688,
  0x0648, 0x0642, 0x0636, 0x0641, 0x06BA, 0x0639, 0x062B, 0x062D, 0x063A, 0x0631, 0x0638, 0x0634, 0x0630, 0x0686, 0x0635, 0x06D2,
  0x06BE, 0x0628, 0x06AF, 0x062E, 0x0646, 0x0691, 0x0645, 0x0698, 0x0644, 0x06C1));
const LISTS = Object.freeze({ en: EN_V1, ur: UR_V1 });
const TASK_ID = Object.freeze({ en: 'en.letter_names26', ur: 'ur.letter_names38' });
const FROM_ID = Object.freeze({ en: 'en.letter_names5', ur: 'ur.letter_names5' });
const LANG_OF = Object.freeze({ [TASK_ID.en]: 'en', [TASK_ID.ur]: 'ur' });
// The title of the letter-name task.
const TITLE = Object.freeze({ en: 'Letter names', ur: 'حروف کے نام' });

const pad = (n) => String(n).padStart(2, '0');
const answerOf = (lang, x) => (lang === 'ur' ? UR_LETTER_NAMES[x] || x : x);

/** The new task from the battery's <lang>.letter_names5 (as served, or as committed): its words, the new cards. */
function letterNamesTask(old, lang) {
  const id = TASK_ID[lang];
  const list = LISTS[lang];
  // the short list's longer run (its extra items and their stop) belongs to the short list, not to this one
  const { base_n: _b, ext_items: _e, ext_stop: _s, stop_note: _n, ...rest } = old;
  const items = list.map((x, k) => ({ id: `${id}.${pad(k + 1)}`, show: x, target: x, answer: answerOf(lang, x), src: `letter-lists.v${LIST_VERSION}.${lang}[${k}]` }));
  const reId = (p) => (p && typeof p.id === 'string' && p.id.startsWith(`${old.id}.`) ? { ...p, id: `${id}${p.id.slice(old.id.length)}` } : p);
  return {
    ...rest,
    id,
    grid: items.map((it) => it.show),
    items,
    practice: (Array.isArray(old.practice) ? old.practice : []).map(reId),
    stop_note: 'EGRA\'s first-row stop is applied when scored (no letter right in the first 10)',
    source: { ...(old.source || {}), items: `letter-lists.js ${lang === 'ur' ? 'UR_V1' : 'EN_V1'} (list version ${LIST_VERSION})` },
    repeat: REPEAT,
    list_version: LIST_VERSION,
  };
}

/** A list of task ids with the old ids swapped for the new. */
const swapIds = (ids, by) => (Array.isArray(ids) && ids.some((x) => by.has(x)) ? ids.map((x) => (by.has(x) ? by.get(x) : x)) : ids);

/** Each <lang>.letter_names5 served as its whole-alphabet task, in its place; the lists of task ids follow. */
function withLetterLists(battery) {
  if (!battery || !Array.isArray(battery.tasks)) return battery;
  const by = new Map();
  const tasks = battery.tasks.map((t) => {
    const lang = t && Object.keys(FROM_ID).find((l) => FROM_ID[l] === t.id);
    if (!lang) return t;
    by.set(t.id, TASK_ID[lang]);
    return letterNamesTask(t, lang);
  });
  if (!by.size) return battery;
  const out = { ...battery, tasks };
  for (const [k, v] of Object.entries(battery)) {
    if (k === 'tasks') continue;
    if (Array.isArray(v)) out[k] = swapIds(v, by);
    else if ((k === 'blocks' || k === 'islands') && v && typeof v === 'object') {
      out[k] = Object.fromEntries(Object.entries(v).map(([b, ids]) => [b, swapIds(ids, by)]));
    }
  }
  return out;
}

/** The marker: a new id's task, built from the file's own short task; null for any other id. */
function letterTaskFor(battery, id) {
  const lang = LANG_OF[id];
  if (!lang || !battery || !Array.isArray(battery.tasks)) return null;
  const old = battery.tasks.find((t) => t && t.id === FROM_ID[lang]);
  return old ? letterNamesTask(old, lang) : null;
}

/** The new tasks' title on a results page ({ en, ur }); null for any other id. */
function titleFor(id) {
  return LANG_OF[id] ? { ...TITLE } : null;
}

// ------------------------------------------------------------------------------------------- plain waw and ye
const PLAIN = Object.freeze({ 'ؤ': 'و', 'ئ': 'ی' });
const plain = (x) => (typeof x === 'string' && Object.prototype.hasOwnProperty.call(PLAIN, x) ? PLAIN[x] : x);
const hasHamza = (x) => typeof x === 'string' && Object.prototype.hasOwnProperty.call(PLAIN, x);
/** The whole-alphabet lists (ur.letter_names38, en.letter_names26) keep their own cards: never swapped here (they hold
 *  no hamza form). The short task, ur.letter_names5, is swapped like the other Urdu letter activities. */
const isLetterNames = (id) => Object.prototype.hasOwnProperty.call(LANG_OF, String(id || ''));
/** An Urdu letter activity: an ur. task on letter names or letter sounds. */
const isUrduLetters = (t) => Boolean(t) && /^ur\./.test(String(t.id || '')) && /^letter_(name|sound)_identification$/.test(String(t.subtask || ''));

/** A tap item with its waw / ye hamza made plain; its own item unchanged when the swap would not be clean. */
function plainItem(it, donors) {
  if (!it || typeof it !== 'object') return it;
  const out = { ...it };
  let changed = false;
  if (Array.isArray(it.options) && it.options.some(hasHamza)) {
    const options = it.options.map(plain);
    if (new Set(options).size !== options.length) return it; // two cards the same: leave the item as it was
    out.options = options;
    changed = true;
  }
  for (const k of ['show', 'grapheme']) if (hasHamza(it[k])) { out[k] = plain(it[k]); changed = true; }
  if (hasHamza(it.target)) {
    const to = plain(it.target);
    const donor = donors.get(to);
    // the target is said aloud: without the plain letter's own clip in this task, the item stays as it was
    if ((it.prompt_audio || it.say) && !donor) return it;
    out.target = to;
    // the plain letter's name as this task says it: its spoken prompt (a tap item), else its answer (a letter-name card)
    if (hasHamza(it.answer) || it.answer === UR_LETTER_NAMES[it.target]) out.answer = (donor && (donor.say || donor.answer)) || UR_LETTER_NAMES[to] || to;
    if (donor) {
      if ('say' in it) out.say = donor.say;
      if ('prompt_audio' in it) out.prompt_audio = donor.prompt_audio;
    }
    changed = true;
  }
  return changed ? out : it;
}

/** One Urdu letter activity with waw / ye hamza made plain, marked hamza_plain; the task itself when nothing changed. */
function plainTask(t) {
  if (!isUrduLetters(t) || isLetterNames(t.id)) return t;
  // the plain letter's own spoken prompt, from an item of this task that already asks for it
  const donors = new Map();
  for (const it of [].concat(t.items || [], t.ext_items || [], t.practice || [])) {
    if (it && (it.target === PLAIN['ؤ'] || it.target === PLAIN['ئ']) && !donors.has(it.target)) donors.set(it.target, it);
  }
  const out = { ...t };
  let changed = false;
  if (Array.isArray(t.grid) && t.grid.some(hasHamza)) { out.grid = t.grid.map(plain); changed = true; }
  for (const k of ['items', 'practice', 'ext_items']) {
    if (!Array.isArray(t[k])) continue;
    const list = t[k].map((it) => plainItem(it, donors));
    if (list.some((it, i) => it !== t[k][i])) { out[k] = list; changed = true; }
  }
  if (!changed) return t;
  out.hamza_plain = true;
  return out;
}

/** The Urdu letter activities, the short letter-name task included, with plain waw and ye. */
function withPlainHamza(battery) {
  if (!battery || !Array.isArray(battery.tasks)) return battery;
  const tasks = battery.tasks.map(plainTask);
  return tasks.some((t, i) => t !== battery.tasks[i]) ? { ...battery, tasks } : battery;
}

/** The marker's card (a task record) for a result that says hamza_plain: the letters the phone showed. */
function plainRecord(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  const out = { ...rec };
  if (Array.isArray(rec.grid)) out.grid = rec.grid.map(plain);
  if (Array.isArray(rec.answers)) out.answers = rec.answers.map((a, i) => (Array.isArray(rec.grid) && hasHamza(rec.grid[i]) && (a === UR_LETTER_NAMES[rec.grid[i]] || hasHamza(a)) ? UR_LETTER_NAMES[plain(rec.grid[i])] || a : a));
  // each item's own letters and, on a letter-name card, its own expected name (the hamza letter's name becomes the plain one's)
  const named = (it) => hasHamza(it.show || it.target) && (hasHamza(it.answer) || it.answer === UR_LETTER_NAMES[it.show || it.target]);
  if (Array.isArray(rec.items)) out.items = rec.items.map((it) => (it && typeof it === 'object' ? { ...it, ...(hasHamza(it.show) ? { show: plain(it.show) } : {}), ...(hasHamza(it.target) ? { target: plain(it.target) } : {}), ...(named(it) ? { answer: UR_LETTER_NAMES[plain(it.show || it.target)] || it.answer } : {}) } : it));
  return out;
}

module.exports = {
  LIST_VERSION, REPEAT, LISTS, TASK_ID, FROM_ID, PLAIN,
  withLetterLists, letterTaskFor, titleFor, withPlainHamza, plainRecord,
  __internals: { letterNamesTask, plainTask, plainItem, isUrduLetters, isLetterNames },
};
