'use strict';

/**
 * The arithmetic of a timed task: from one verdict per item to the numbers a results page shows. No file, network or
 * clock in here.
 *
 *   attempted    up to the last item the child reached (the phone's own word when it has one, else the last item the
 *                model heard)
 *   correct      the right ones among those; 0 when an early-stop rule stopped the task
 *   per_minute   correct per minute on the time the child used (the phone's clock), 1 to 60 seconds
 * These follow the usual rules of an early-grade reading test: an item skipped before the last one reached is wrong,
 * a self-correction is right, and nothing after the last item reached counts either way.
 */

const { SECONDS, oneDecimal } = require('./util');

const REPEAT_TAIL_MS = 500;     // a repeating list's recording is cut this long after the first pass's last card closed
// a final card on show for less than this when the time ran out was presented, not attempted
const SHORT_LAST_MS = 500;

/** The time the child used, seconds (the phone's clock), 1–60. */
function usedSeconds(res) {
  const ms = Number(res && res.time_used_ms);
  if (!Number.isFinite(ms) || ms <= 0) return SECONDS;
  return Math.max(1, Math.min(SECONDS, ms / 1000));
}

/**
 * Timed rows from per-position verdicts; a gap before the last reached item is wrong (skipped = incorrect).
 * `presented` (the `ceiling` switch, a list run past its first items): the cells the phone presented, which count as
 * attempted. A presented cell with no answer heard is attempted and wrong (no response), reason 'no_response', never
 * not_reached; a clip muted for holding no voice (no_speech) stays not_reached. null (switch off, or a task with no
 * longer list): the plain rows.
 */
function timedRows(refs, verdictOf, { presented = null } = {}) {
  const v = refs.map((_, k) => verdictOf(k));
  let last = 0;
  v.forEach((x, k) => { if (x.verdict !== 'not_reached') last = k + 1; });
  const silentPass = (x, k) => presented != null && k < presented && x.verdict === 'not_reached' && !x.no_speech;
  return refs.map((ref, k) => ({ i: k + 1, ref, verdict: (v[k].verdict === 'not_reached' && k < last) || silentPass(v[k], k) ? 'wrong' : v[k].verdict, ...(silentPass(v[k], k) ? { reason: 'no_response' } : {}), heard: v[k].heard || '', conf: v[k].conf, ...(v[k].no_speech ? { no_speech: true } : {}), ...(v[k].gate || {}) }));
}

function firstRowStopped(rows, n) {
  if (!(n > 0) || rows.length < n) return false;
  return rows.slice(0, n).every((r) => r.verdict !== 'correct');
}

function timedNumbers(rows, res, { stopped, attemptedTo = null, pending = false, fullMinute = false }) {
  let attempted = 0;
  rows.forEach((r) => { if (r.verdict !== 'not_reached') attempted = r.i; });
  if (attemptedTo != null) attempted = attemptedTo;
  const correct = stopped ? 0 : rows.filter((r) => r.i <= attempted && r.verdict === 'correct').length;
  // no phone clock (the `ceiling` switch): no rate until it is known, never an assumed minute
  if (pending) return { correct, attempted, per_minute: null, seconds_used: null };
  // the `storyMinute` switch: a story run that stopped before the last line is rated on the whole minute
  const used = fullMinute ? SECONDS : usedSeconds(res);
  return { correct, attempted, per_minute: correct ? oneDecimal((correct / used) * SECONDS) : 0, seconds_used: oneDecimal(used) };
}

/** The phone's clock is missing (or 0): usedSeconds would assume the minute. */
const noClock = (res) => { const ms = Number(res && res.time_used_ms); return !Number.isFinite(ms) || ms <= 0; };

/**
 * A timed task with no clock from the phone. With the `ceiling` switch on: no rate (rate_pending). Off: the minute is
 * assumed and the marks say so (seconds_assumed). A result with its clock gets no key.
 */
const clockPending = (deps, res) => deps.ceiling === true && noClock(res);
function clockDetail(pending, res) {
  if (pending) return { rate_pending: true };
  return noClock(res) ? { seconds_assumed: true } : null;
}

/**
 * A list run past its first items carries the whole list; the model is given the items the child reached, never fewer
 * than the first items (a run that stopped inside them is prompted exactly as a short list). A task without base_n:
 * the whole list.
 */
function shownOf(rec, list, reached) {
  const base = Number(rec.base_n);
  if (!(base > 0)) return list;
  return list.slice(0, Math.max(reached == null ? list.length : reached, base));
}

/**
 * What a longer run's marks add beside the plain numbers. of_all: items reached; of_base / correct_base: the first
 * items, the fixed anchor the level ladder reads (every child sees those, so they compare); seconds_assumed: the phone
 * left no clock and the minute was assumed; rate_pending (the `ceiling` switch on): no clock, so no rate. A run that
 * did not go past the first items gets no new key unless its rate is pending.
 */
function ceilingDetail(rec, rows, numbers, { stopped, pending, res }) {
  const base = Number(rec.base_n);
  const extra = pending ? { rate_pending: true } : {};
  if (!(base > 0)) return clockDetail(pending, res);
  const right = (r) => !stopped && r.i <= numbers.attempted && r.verdict === 'correct';
  return {
    of_all: numbers.attempted,
    of_base: base,
    correct_base: rows.filter((r) => r.i <= base && right(r)).length,
    ...(pending ? extra : noClock(res) ? { seconds_assumed: true } : {}),
  };
}

/**
 * A repeating list (rec.repeat: the whole-alphabet letter lists, which start again from the first card when a child
 * finishes them with time left): the result as its first pass ran. The cells of later passes are dropped, the time
 * used is the first pass's when the list was finished, and `cut` (seconds into the recording) is where the first pass
 * ended, set only when cards were shown after it. Any other task: as it is.
 */
function firstPassOf(rec, res) {
  if (!rec || !rec.repeat || !res) return { res, cut: null, detail: null };
  const cells = Array.isArray(res.cells) ? res.cells : null;
  const later = (c) => Boolean(c) && Number(c.pass) > 1;
  const repeats = (cells ? cells.filter(later).length : 0) || (Number(res.repeat_cells) > 0 ? Number(res.repeat_cells) : 0);
  const fp = Number(res.first_pass_ms);
  const done = res.first_pass_ms != null && Number.isFinite(fp) && fp > 0;
  const start = Number(res.rec_start_ms) > 0 ? Number(res.rec_start_ms) : 0;
  const cut = done && repeats > 0 && fp > start ? Math.round((fp - start + REPEAT_TAIL_MS) / 100) / 10 : null;
  return {
    res: { ...res, ...(cells ? { cells: cells.filter((c) => !later(c)) } : {}), ...(done ? { time_used_ms: fp } : {}) },
    cut,
    detail: { first_pass_s: done ? oneDecimal(fp / 1000) : null, repeat_cells: repeats, clip_to_s: cut },
  };
}

/**
 * The phone left its final cell out of what was attempted (closed by the clock in under half a second, so its
 * last_item_index names the cell before it, null when it was the first). The phone's own word decides, so the marker's
 * attempted always equals the phone's; a phone without that rule names the final cell.
 */
function shortLast(res) {
  const c = res.cells[res.cells.length - 1];
  if (!c || c.how !== 'time_up' || !(Number(c.ms) < SHORT_LAST_MS)) return false;
  if (!Object.prototype.hasOwnProperty.call(res, 'last_item_index')) return false;
  return res.last_item_index !== c.i;
}

/** One item at a time: the phone knows the last cell the child reached (cells[] / last_item_index). */
function reachedOf(task, res, n) {
  if (task.present !== 'one_at_a_time' || !res) return null;
  if (Array.isArray(res.cells) && res.cells.length) return Math.min(n, res.cells.length - (shortLast(res) ? 1 : 0));
  return Number.isInteger(res.last_item_index) ? Math.min(n, res.last_item_index + 1) : null;
}

/**
 * The first word (1-based) of the story's last printed line, from the story's own line table ({ from, to } word
 * ranges, 0-based). Without a table, the convention lastWordOf uses: 10 words a line.
 */
function lastLineStart(lines, n) {
  const last = Array.isArray(lines) && lines.length ? lines[lines.length - 1] : null;
  if (last && Number.isInteger(last.from) && last.from >= 0) return last.from + 1;
  return n > 0 ? Math.floor((n - 1) / 10) * 10 + 1 : 1;
}

/**
 * Which minute a story run is rated on (the `storyMinute` switch). 'last_line_reached': the marker's attempted count
 * reaches the last line's first word, or the phone's last-word index (0-based) does; the phone's clock is used.
 * 'full_60': neither does, so the rate is taken over the whole minute. null (no stamp, nothing changes): a run without
 * a rate (the clock pending, or no clock at all), a first-line stop (by the phone or by the marker: no words count).
 * A run that used the whole time keeps its clock, which is the minute, and is stamped 'full_60'.
 */
function minuteOf(numbers, res, lines, n, { stopped, pending }) {
  const why = res && res.stop_reason;
  if (pending || noClock(res) || stopped || why === 'early_stop_first_line') return null;
  if (why === 'time_up') return 'full_60';
  const L = lastLineStart(lines, n);
  const tappedTo = res && Number.isInteger(res.last_word_index) ? res.last_word_index : -1;
  return numbers.attempted >= L || tappedTo >= L - 1 ? 'last_line_reached' : 'full_60';
}

/**
 * The last word read, from the recording (the model's last word that is not "not reached"); the tapped word (the
 * coach's, or the child's own: `tapper`) is the cross-check. A recording with no speech uses the tapped word. 'differ'
 * when the two are more than one line apart (lines: the story's { from, to } word ranges, 0-based; without them, 10
 * words a line).
 */
function lastWordOf(rows, tapped, lines, tapper = 'coach') {
  let heard = 0;
  rows.forEach((r) => { if (r.verdict !== 'not_reached') heard = r.i; });
  const mute = rows.length > 0 && rows.every((r) => r.no_speech);
  const lineOf = (n) => {
    if (!(n > 0)) return 0;
    const at = (lines || []).findIndex((l) => n - 1 >= l.from && n - 1 <= l.to);
    return at >= 0 ? at + 1 : Math.ceil(n / 10);
  };
  const differ = tapped == null ? false : (mute ? heard !== tapped : Math.abs(lineOf(heard) - lineOf(tapped)) > 1);
  const useCoach = mute && tapped != null;
  return { attempted: useCoach ? tapped : heard, heard, source: useCoach ? tapper : 'recording', check: tapped == null ? null : differ ? 'differ' : 'agree' };
}

module.exports = {
  REPEAT_TAIL_MS, SHORT_LAST_MS, usedSeconds, timedRows, firstRowStopped, timedNumbers, noClock, clockPending, clockDetail, shownOf, ceilingDetail,
  firstPassOf, shortLast, reachedOf, lastLineStart, minuteOf, lastWordOf,
};
