'use strict';

/**
 * The test files ("batteries"): one JSON file per form and language, named <form>.json, e.g. sa.coach.G3.A.en.json.
 * They are the very files the child's page fetches, so the marker reads the items exactly as the child saw them.
 *
 *   createBatteries({ dirs })              the folders to look in, in order: the first that has the file wins
 *     .read(form)                          the file as it is served, or null
 *     .phoneBattery(grade, form, lang)     the file for marking, in the language asked for when the form has one
 *     .forSession(session, lang)           the same, for a session
 *   createBatteries.forMarking(battery)    see below
 *
 * One shape difference is bridged here. A timed list that goes on past its first few items is SERVED as one list:
 * `items` holds the first `base_n` items and then the rest (each marked `ext: true`). The marking code was written
 * against the form in which the rest sits apart, in `ext_items`, because it marks a run that stayed inside the first
 * items on those items alone, and a run that went past them on the whole list. forMarking() puts the two apart again
 * at `base_n`. A file that already keeps them apart is left as it is.
 */

const fs = require('fs');
const path = require('path');

// A form is a file name: letters, digits, dot, dash and underscore, never starting with a dot, never a path.
const FORM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

/** One task with its longer list put apart from its first items; the task itself when there is nothing to part. */
function apart(t) {
  const base = Number(t && t.base_n);
  if (!t || Array.isArray(t.ext_items) || !(base > 0) || !Array.isArray(t.items) || t.items.length <= base) return t;
  const items = t.items.slice(0, base);
  const out = { ...t, items, ext_items: t.items.slice(base) };
  if (Array.isArray(t.grid)) out.grid = items.map((it) => (it.show != null ? it.show : it.target));
  return out;
}

const marked = new WeakMap();
/** The test file as the marking code reads it (never changed in place; the same object for the same file). */
function forMarking(battery) {
  if (!battery || !Array.isArray(battery.tasks)) return battery || null;
  if (!marked.has(battery)) {
    const tasks = battery.tasks.map(apart);
    marked.set(battery, tasks.some((t, i) => t !== battery.tasks[i]) ? { ...battery, tasks } : battery);
  }
  return marked.get(battery);
}

/** The same form in another language: sa.coach.G3.A.ur → sa.coach.G3.A.en. A form with no language ending: itself. */
function inLanguage(form, lang) {
  const m = /^(.+)\.(en|ur)$/.exec(String(form || ''));
  return m && (lang === 'en' || lang === 'ur') ? `${m[1]}.${lang}` : String(form || '');
}

function createBatteries({ dirs = [] } = {}) {
  const folders = dirs.map((d) => path.resolve(d));
  const cache = new Map(); // file → { mtimeMs, size, battery }

  function fileOf(form) {
    if (typeof form !== 'string' || !FORM_RE.test(form)) return null;
    for (const dir of folders) {
      const file = path.join(dir, `${form}.json`);
      let st = null;
      try { st = fs.statSync(file); } catch (_) { st = null; }
      if (st && st.isFile()) return { file, mtimeMs: st.mtimeMs, size: st.size };
    }
    return null;
  }

  /** The test file as it is served; null when no folder has it or it is not a test file. Read again when it changes. */
  function read(form) {
    const f = fileOf(form);
    if (!f) return null;
    const had = cache.get(f.file);
    if (had && had.mtimeMs === f.mtimeMs && had.size === f.size) return had.battery;
    let battery = null;
    try { battery = JSON.parse(fs.readFileSync(f.file, 'utf8')); } catch (_) { battery = null; }
    if (!battery || !Array.isArray(battery.tasks)) battery = null;
    cache.set(f.file, { mtimeMs: f.mtimeMs, size: f.size, battery });
    return battery;
  }

  /**
   * The file a task is marked against. `lang` is the language of the task's row: the form's file in that language
   * when there is one (both files of a form hold the same tasks), else the form's own file. `grade` is not used to
   * find the file (the form's name already says it); it is kept so the marking code calls this as it always has.
   */
  function phoneBattery(grade, form, lang) {
    return forMarking(read(inLanguage(form, lang)) || read(form));
  }

  const forSession = (session, lang) => (session ? phoneBattery(session.grade, session.form, lang || session.lang) : null);

  return { dirs: folders, read, phoneBattery, forSession };
}

module.exports = createBatteries;
module.exports.forMarking = forMarking;
module.exports.inLanguage = inLanguage;
module.exports.FORM_RE = FORM_RE;
