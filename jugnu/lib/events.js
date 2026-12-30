'use strict';

/**
 * What the page says happened during a test (events), cleaned on the way in.
 *
 * A batch carries every event the page logged. The session keeps only some kinds, each with a bounded value, and at
 * most MAX_KEPT_EVENTS ordinary ones; a skip or a stop is always kept, so a results page can say who ended what.
 *
 *   cleanEvent(e)            the four fields every event must have, or null for one that is not an event
 *   keptEvents(batch)        the events of one batch that the session keeps, in batch order
 *   keepEvents(had, events)  those joined to what the session already holds: no event twice (by seq), one start and
 *                            one sound check per attempt, the cap applied
 */

const ITEM_RE = /^[A-Za-z0-9_.-]{1,40}$/;

// the session timings an event leaves: when each part and each hand-over happened (the phone's clock)
const TIMED = ['session_start', 'audio_check', 'task_start', 'task_end', 'handover_in', 'handover_out', 'coach_unlock', 'reload_resume', 'battery_end'];
// Every skip and stop, one record each (task_id names the part): back, the coach ending a section or the test, a
// restart, the reminder after a silence, moving on from an unfinished part, the coach skipping a part's instructions.
const STOP_TYPES = ['back', 'end_section', 'end_test', 'restart', 'silence_repeat', 'incomplete_move_on', 'skip_instructions'];
// How ready the phone was, so a slow or refused start can be read afterwards: device_ready (voice, clips cached,
// storage), the voice stopping and its "try again", a late "no voice" verdict inside a timed task and how that wait
// ended, and a newer offline worker taking the page over mid-session.
const DEVICE_TYPES = ['device_ready', 'voice_not_ready', 'voice_retry', 'voice_late_none', 'voice_deferred_end', 'worker_swap'];
// practice_answer { item_id, value: { value, ok, try } }: each practice tap. One retry, then the answer is shown: at
// most 2 per practice item, 4 per part.
const PRACTICE_TYPES = ['practice_answer'];
// How many answer cards the child could reach on the screen at each listen-and-tap item and story question.
const REACH_TYPES = ['cards_reach', 'options_reach'];
// The session's start and its sound check ({ heard, tries }). One of each per attempt: the earliest start and the
// LATEST sound check (one per try, tries counting up, nothing after a pass: the last is the pass or the last miss).
const ONCE_TYPES = ['session_start', 'audio_check'];
const LATEST_ONCE = 'audio_check';
// record_stop { task_id, value: { duration_ms, parts } }: the recorder's stop. read_on { task_id, value: { ms, ended,
// limit_s } }: how long the child read on after the story's minute, and what ended it. One per task, the last.
const LAST_PER_TASK = ['record_stop', 'read_on'];
// mic_check { value: { ok, rms } }: the microphone check's answer. One per attempt, the last.
const LAST_PER_ATTEMPT = ['mic_check'];
// the events the session keeps as they are (device.events): what the timings cannot say
const KEPT = ['visibility_lost', 'resumed', 'mercy', 'early_stop_silence', 'mic_unavailable', 'voice', 'voice_held', 'back_blocked', 'handover_in', 'handover_out', 'warmup_result', 'lang_switch', 'no_reading_skip', ...STOP_TYPES, ...DEVICE_TYPES, ...PRACTICE_TYPES, ...REACH_TYPES, ...ONCE_TYPES, ...LAST_PER_TASK, ...LAST_PER_ATTEMPT];
const MAX_EVENT_DATA = 300; // characters of JSON
// a batch keeps at most this many practice taps of one part (the page logs at most 4); the first ones
const MAX_PRACTICE_PER_TASK = 4;

const isInt = (n) => Number.isInteger(n) && n >= 0;

function cleanEvent(e) {
  if (!e || typeof e !== 'object' || !isInt(e.seq) || typeof e.type !== 'string' || !e.type) return null;
  return { seq: e.seq, type: e.type, at: typeof e.at === 'string' ? e.at : null, task_id: typeof e.task_id === 'string' ? e.task_id : null };
}

function keptEvent(e) {
  let data = e.value !== undefined ? e.value : (e.data !== undefined ? e.data : null);
  try {
    if (data !== null && JSON.stringify(data).length > MAX_EVENT_DATA) data = null;
  } catch (_) {
    data = null;
  }
  const out = { seq: e.seq, type: e.type, task_id: typeof e.task_id === 'string' ? e.task_id : null };
  // the item the event happened on, when it names one (a practice tap's item)
  if (typeof e.item_id === 'string' && ITEM_RE.test(e.item_id)) out.item_id = e.item_id;
  out.at = typeof e.at === 'string' ? e.at : null;
  out.data = data;
  return out;
}

/** The events the session keeps, in batch order: KEPT types, a part's practice taps up to MAX_PRACTICE_PER_TASK, the
 *  first session_start and the last audio_check of the batch (ONCE_TYPES), the last record_stop of each task and the last mic_check. */
function keptEvents(events) {
  const practice = new Map();
  const once = new Set();
  const lastCheck = events.reduce((m, e) => (e && e.type === LATEST_ONCE ? e : m), null);
  const lastOfTask = new Map();
  for (const e of events) if (e && LAST_PER_TASK.includes(e.type)) lastOfTask.set(`${e.type}|${e.task_id}`, e);
  const lastOfBatch = new Map();
  for (const e of events) if (e && LAST_PER_ATTEMPT.includes(e.type)) lastOfBatch.set(e.type, e);
  return events.filter((e) => {
    if (!KEPT.includes(e.type)) return false;
    if (e.type === LATEST_ONCE) return e === lastCheck;
    if (LAST_PER_TASK.includes(e.type)) return lastOfTask.get(`${e.type}|${e.task_id}`) === e;
    if (LAST_PER_ATTEMPT.includes(e.type)) return lastOfBatch.get(e.type) === e;
    if (ONCE_TYPES.includes(e.type)) {
      if (once.has(e.type)) return false;
      once.add(e.type);
      return true;
    }
    if (!PRACTICE_TYPES.includes(e.type)) return true;
    const n = (practice.get(e.task_id) || 0) + 1;
    practice.set(e.task_id, n);
    return n <= MAX_PRACTICE_PER_TASK;
  }).map(keptEvent);
}

// ------------------------------------------------------------------ across batches: what the session holds

// the kept events a session holds (device.events); past the cap the oldest are kept (the latest attempt's first)
const MAX_KEPT_EVENTS = 200;
// a skip or stop (STOP_TYPES) is never dropped by the cap
const AUDIT = new Set(STOP_TYPES);
// one row of each per attempt: the earliest session_start and the LATEST audio_check. An event's attempt = the restart
// rows below its seq, so every attempt keeps its own pair.
const FIRST_ONLY = new Set(['session_start']);
const LAST_ONLY = new Set(['audio_check']);
// the recorder's stop and the story's read-on, one per task and attempt (the LAST), outside the cap like AUDIT: bounded
// by the task count, so they displace no other row and are never dropped
const LAST_PER_TASK_SET = new Set(LAST_PER_TASK);
// the microphone check's answer, one per attempt (the LAST: a retry overwrites), outside the cap the same way
const LAST_PER_ATTEMPT_SET = new Set(LAST_PER_ATTEMPT);

function keepEvents(had, events) {
  const list = Array.isArray(had) ? had.slice() : [];
  const seen = new Set(list.map((e) => e.seq));
  for (const e of events) if (!seen.has(e.seq)) { seen.add(e.seq); list.push(e); }
  list.sort((x, y) => x.seq - y.seq);
  const pick = new Map(); // `${attempt}|${type}` → the row that stays
  const attemptOfRow = new Map();
  let attempt = 0;
  for (const e of list) {
    if (e.type === 'restart') attempt += 1;
    attemptOfRow.set(e, attempt);
    if (FIRST_ONLY.has(e.type) || LAST_ONLY.has(e.type)) {
      const k = `${attempt}|${e.type}`;
      if (LAST_ONLY.has(e.type) || !pick.has(k)) pick.set(k, e);
    }
    if (LAST_PER_TASK_SET.has(e.type)) pick.set(`${attempt}|${e.type}|${e.task_id}`, e);
    if (LAST_PER_ATTEMPT_SET.has(e.type)) pick.set(`${attempt}|${e.type}`, e);
  }
  const stays = new Set(pick.values());
  const once = (e) => FIRST_ONLY.has(e.type) || LAST_ONLY.has(e.type) || LAST_PER_TASK_SET.has(e.type) || LAST_PER_ATTEMPT_SET.has(e.type);
  const sorted = list.filter((e) => !once(e) || stays.has(e));
  const uncapped = (e) => AUDIT.has(e.type) || LAST_PER_TASK_SET.has(e.type) || LAST_PER_ATTEMPT_SET.has(e.type);
  // the cap (uncapped rows never count): the latest attempt's rows first, oldest first within an attempt, so an ended
  // attempt (below a restart) gives way to the one being run; the row stays in seq order
  const ranked = sorted.filter((e) => !uncapped(e))
    .sort((x, y) => (attemptOfRow.get(y) - attemptOfRow.get(x)) || (x.seq - y.seq));
  const kept = new Set(ranked.slice(0, MAX_KEPT_EVENTS));
  return sorted.filter((e) => uncapped(e) || kept.has(e));
}

module.exports = { ITEM_RE, TIMED, STOP_TYPES, KEPT, MAX_EVENT_DATA, MAX_PRACTICE_PER_TASK, MAX_KEPT_EVENTS, isInt, cleanEvent, keptEvent, keptEvents, keepEvents };
