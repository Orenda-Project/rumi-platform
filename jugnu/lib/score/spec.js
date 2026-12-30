'use strict';

/**
 * Finding the task a row was recorded for, exactly as the phone ran it.
 *
 * The test file (lib/batteries.js) holds each task once, but what a child was served can differ from it in three ways,
 * and a recording must be marked against what was on the screen:
 *   - a story can have several versions (variants), of which the phone shows one;
 *   - the short form can run a part with a few more items, taken from the file's spare items (lib/counts.js);
 *   - a timed list can go on past its first items when the child gets that far (base_n, ext_items).
 * The phone leaves word of each on its result (the questions it asked, base_n, served_n, the cells it showed), and the
 * functions below read that. Nothing here guesses a task the file does not have.
 */

const { countsTask } = require('../counts');
const { letterTaskFor } = require('../letter-lists');
const { resultOf, keysOf } = require('./util');

/** The page's own hash (FNV-1a), so the marker picks the story version the phone did. */
function hash(s) {
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
  return x;
}

/** A row's language: its task id's prefix, else its own lang. */
const rowLang = (row) => (/^(ur|en)\./.test(row.block) ? row.block.slice(0, 2) : (row.lang === 'en' ? 'en' : 'ur'));

/**
 * Which version of a story the phone showed, from what the phone left behind (the `variantWait` switch). The phone's
 * own word on its result wins ({ from: 'phone', id }, id null: the story without rotation); else the story's questions
 * row, whose asked ids name the version ({ from: 'questions', id }); a questions row that asked nothing, or a story
 * with no questions task, gives nothing to go on ({ from: 'guess' }: the hash). undefined: its questions row has not
 * come yet (wait). null: not a story with versions (nothing to decide).
 */
function shownVariant(session, row, load) {
  const lang = rowLang(row);
  const b = load(session.grade, session.form, lang) || load(session.grade, 'A', lang);
  const tasks = (b && Array.isArray(b.tasks)) ? b.tasks : [];
  const t = tasks.find((x) => x && x.id === row.block);
  if (!t || t.kind !== 'passage' || !Array.isArray(t.variants) || !t.variants.length) return null;
  const res = resultOf(row) || {};
  if (Object.prototype.hasOwnProperty.call(res, 'variant')) {
    const id = res.variant && typeof res.variant === 'object' ? res.variant.id : res.variant;
    return { from: 'phone', id: typeof id === 'string' && id ? id : null };
  }
  const comp = tasks.find((x) => x && x.depends_on && x.depends_on.task === t.id && Array.isArray(x.variants));
  if (!comp || comp.variants.length !== t.variants.length) return { from: 'guess' };
  if (!(session.askedBy instanceof Map) || !session.askedBy.has(comp.id)) return undefined;
  const asked = session.askedBy.get(comp.id) || [];
  const at = comp.variants.findIndex((v) => (v.items || []).some((q) => asked.includes(q.id)));
  return at >= 0 ? { from: 'questions', id: t.variants[at].id } : { from: 'guess' };
}

/**
 * The form the phone SERVED, from what it recorded on its result, never from how far the child got (a child cut off on
 * the 2nd of 5 sums sends cells .01 and .02, which the 2-item form has too). served_n is the number of items the phone
 * served (a one-at-a-time result); for a list that can go on past its first items the served list also carries the
 * rest, so there base_n, the number of first items it served, says which form. null: an older result that recorded
 * neither, or a number neither form has.
 */
function servedForm(t, c, res) {
  // a list that can go on: the first items served decide (served_n counts the rest too there)
  const base = Number(res.base_n);
  const cBase = Number(c.base_n);
  const tBase = Number(t.base_n);
  if (base > 0 && cBase > 0 && tBase > 0 && cBase !== tBase) {
    if (base === cBase) return c;
    if (base === tBase) return t;
  }
  const n = Number(res.served_n);
  if (n > 0 && n === c.items.length) return c;
  if (n > 0 && n === t.items.length) return t;
  return null;
}

/**
 * The task with the short form's counts, when that is what the phone ran: the form its result says it served
 * (servedForm). A result that does not say (an older phone) is the counted form when it names an item only that form
 * carries (a one-at-a-time cell, a per-item clip, a marked answer), or reached more cells than the file's own task
 * has. Else the task as it is.
 */
function ranCounts(battery, t, row) {
  const c = countsTask(battery, t);
  if (c === t || c.items.length === t.items.length) return t;
  const res = resultOf(row) || {};
  const served = servedForm(t, c, res);
  if (served) return served;
  const own = new Set(t.items.map((x) => x.id));
  const seen = [].concat(
    (Array.isArray(res.cells) ? res.cells : []).map((x) => x && x.item_id),
    (Array.isArray(res.rec_marks) ? res.rec_marks : []).map((x) => x && x.item_id),
    keysOf(row).map((x) => x.i),
  ).filter((id) => typeof id === 'string');
  const more = seen.some((id) => !own.has(id)) || (Array.isArray(res.cells) && res.cells.length > t.items.length);
  return more ? c : t;
}

/**
 * The number of first items the child was SERVED, which the phone records on its result (base_n); a result without it
 * was served the file's own.
 */
function servedBase(t, row) {
  const res = resultOf(row) || {};
  return Number(res.base_n) > 0 ? Number(res.base_n) : Number(t.base_n);
}

/**
 * A timed list that can go on past its first items: the task keeps those first items, their grid and stop, and carries
 * the rest beside them (base_n, ext_items, ext_stop). A run whose cells go past base_n (and past the counted form's own
 * number of items) ran the longer list: the task as it ran (items + ext_items, the grid rebuilt, ext_stop as its stop).
 * Any other run (one that stopped inside the first items) is the task with its first items only. null: not a longer
 * run.
 */
function extendedOf(t, row, ran = 0) {
  const base = servedBase(t, row);
  if (!(base > 0) || !Array.isArray(t.ext_items) || !t.ext_items.length) return null;
  const res = resultOf(row) || {};
  // the phone's own base says what was served (its counted form included); else the counted form's size is inferred
  const served = Number(res.base_n) > 0;
  if (!(Array.isArray(res.cells) && res.cells.length > (served ? base : Math.max(base, ran)))) return null;
  const items = (t.items || []).concat(t.ext_items);
  const out = { ...t, items, base_n: base };
  if (Array.isArray(t.grid)) out.grid = items.map((x) => x.show);
  if (t.ext_stop) out.stop = t.ext_stop;
  return out;
}

/**
 * A task as the phone ran it (letters / words / numbers / sums one at a time, the story with its own punctuation), as
 * one record the markers in tasks.js read. The story version is the phone's rotation: the one whose questions were
 * asked in this session, else hash(the phone's session id) mod the number of versions.
 */
function phoneSpecFor(session, row, load, shown = null) {
  const lang = rowLang(row);
  const b = load(session.grade, session.form, lang) || load(session.grade, 'A', lang);
  const tasks = (b && Array.isArray(b.tasks)) ? b.tasks : [];
  // the whole-alphabet letter lists are not in the file: built from its <lang>.letter_names5 (lib/letter-lists.js)
  let t = tasks.find((x) => x && x.id === row.block) || letterTaskFor(b, row.block);
  if (!t) return null;
  // the counted form first: a run of exactly its number of cells is that form, not the longer list
  const asRun = ranCounts(b, t, row);
  const extended = extendedOf(t, row, asRun.items.length);
  t = extended ? ranCounts(b, extended, row) : asRun;
  let variant = null;
  const base = shown && shown.from !== 'guess' && shown.id == null; // the phone showed the story without rotation
  if (!base && Array.isArray(t.variants) && t.variants.length) {
    const res = resultOf(row) || {};
    const asked = Array.isArray(res.asked) && res.asked.length ? res.asked : (Array.isArray(session.asked) ? session.asked : []);
    const comp = t.kind === 'passage' ? tasks.find((x) => x && x.depends_on && x.depends_on.task === t.id && Array.isArray(x.variants)) : t;
    const pinned = shown && shown.from !== 'guess' ? t.variants.findIndex((v) => v.id === shown.id) : -1;
    let at = pinned >= 0 ? pinned : comp && comp.variants.length === t.variants.length
      ? comp.variants.findIndex((v) => (v.items || []).some((q) => asked.includes(q.id))) : -1;
    if (at < 0 && typeof res.session_id === 'string') at = hash(res.session_id) % t.variants.length;
    const v = t.variants[Math.max(0, at)];
    t = { ...t, items: v.items || t.items, passage: v.passage || t.passage, stop: v.stop || t.stop };
    variant = { id: v.id, src: v.src || null };
  }
  const items = Array.isArray(t.items) ? t.items : [];
  const one = t.present === 'one_at_a_time';
  const stop = t.stop || {};
  const record = {
    // each item's own show next to its own answer (never zipped against a separately ordered grid)
    grid: items.length && items.every((x) => x.show != null) ? items.map((x) => String(x.show)) : (t.grid || []),
    answers: items.map((x) => (x.answer == null ? null : String(x.answer))),
    per_row: one ? items.length : Number(t.per_row) || 10,
    stop: stop.type ? stop : (stop.first_line_n ? { type: t.kind === 'passage' ? 'first_line' : 'first_row', n: stop.first_line_n } : {}),
    passage: t.passage ? { ...t.passage, words: items } : undefined,
    questions: t.kind === 'questions' || t.kind === 'listen_questions' ? items : undefined,
    items,
    time_limit_s: t.time_limit_s || null,
    // a run past the first items is marked on the longer list (base_n says how many first items there are)
    ...(extended ? { base_n: Number(t.base_n) } : {}),
    ...(Array.isArray(t.ext_items) || extended ? { extends: true } : {}),
    // the whole-alphabet letter lists: each letter marked once, at its first showing (timed.js firstPassOf)
    ...(t.repeat ? { repeat: t.repeat } : {}),
    ...(t.list_version != null ? { list_version: t.list_version } : {}),
  };
  return { spec: { task: t.id, kind: t.kind, subtask: t.subtask, lang: t.lang || row.lang || lang, present: t.present || null, record }, variant };
}

module.exports = { hash, rowLang, shownVariant, servedForm, ranCounts, servedBase, extendedOf, phoneSpecFor };
