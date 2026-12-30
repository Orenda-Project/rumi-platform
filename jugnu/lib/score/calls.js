'use strict';

/**
 * Reaching outside from the marker: reading a clip and asking the model, each inside a time limit.
 *
 * Every outside wait is bounded. One model or clip call that never answered would otherwise hold a sweep for ever. A
 * call past its limit is a failure with reason 'timeout', and the row is tried again. `deps.limits` (ms) overrides the
 * limits below in tests.
 */

const { oneDecimal } = require('./util');

const LIMITS = { model: 60 * 1000, stt: 60 * 1000, clip: 30 * 1000, vad: 30 * 1000, sweep: 90 * 1000 };
const SECTION_LEAD_MS = 1000;   // a section stretch starts this long before the item's answer window opens
const SECTION_TAIL_MS = 2500;   // the last stretch ends this long after its screen moved on

/**
 * run(signal), bounded: rejects with reason 'timeout' (and the stage) once `ms` pass, whether or not the callee
 * honours the signal. A callee that does (the model call, ffmpeg) also stops its own work.
 */
function bounded(stage, ms, run) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((resolve, reject) => {
    const fail = () => { const e = new Error(`${stage}_timeout`); e.reason = 'timeout'; e.stage = stage; reject(e); };
    signal.addEventListener('abort', fail, { once: true });
    Promise.resolve().then(() => run(signal)).then(resolve, reject).finally(() => signal.removeEventListener('abort', fail));
  });
}
const limitOf = (deps, k) => Number((deps.limits || {})[k]) || LIMITS[k];
const clipOf = (deps, key) => bounded('clip', limitOf(deps, 'clip'), (signal) => deps.clipOf(key, signal));
const sec = (ms) => Math.round(Math.max(0, ms) / 100) / 10;

/**
 * One recording for a whole part (the page's section recording): each marked item's stretch of the task's one clip, in
 * recording order, as [{ item_id, from_s, to_s }]; null when the row is not a section recording or has no usable marks.
 * A stretch runs from a second before the item's answer window opened to the moment the next item was asked (the
 * last: two and a half seconds after its screen moved on), so an answer given early or late is never cut.
 */
function sectionWindows(row, res) {
  if (!res || res.rec_section !== true || !row.audio_r2_key || !Array.isArray(res.rec_marks)) return null;
  const n = (x) => (x === null || x === undefined || x === '' ? NaN : Number(x));
  const marks = res.rec_marks.filter((m) => m && typeof m.item_id === 'string' && Number.isFinite(n(m.answer_ms)))
    .sort((a, b) => (Number.isFinite(n(a.ask_ms)) ? n(a.ask_ms) : n(a.answer_ms)) - (Number.isFinite(n(b.ask_ms)) ? n(b.ask_ms) : n(b.answer_ms)));
  if (!marks.length) return null;
  return marks.map((m, k) => {
    const from = Math.max(0, n(m.answer_ms) - SECTION_LEAD_MS);
    const next = marks[k + 1];
    const end = Number.isFinite(n(m.end_ms)) ? n(m.end_ms) : n(m.answer_ms);
    let to = next && Number.isFinite(n(next.ask_ms)) ? n(next.ask_ms) : end + SECTION_TAIL_MS;
    if (to <= from) to = Math.max(end + SECTION_TAIL_MS, from + 500);
    return { item_id: m.item_id, from_s: sec(from), to_s: sec(to) };
  });
}

/** The section's stretches by item id, cut from one read of the file; null when the row is not a section recording. */
async function sectionClips(deps, row, res) {
  const windows = sectionWindows(row, res);
  if (!windows) return null;
  const clips = await bounded('clip', 2 * limitOf(deps, 'clip'), (signal) => deps.sliceOf(row.audio_r2_key, windows, signal));
  return new Map(windows.map((w, k) => [w.item_id, clips[k]]).filter(([, c]) => c));
}

/** One model call for a clip. Its cost, time and any error are added to `calls`, which is kept with the marks. */
async function call(deps, calls, { prompt, schema, clip, job, name = null }) {
  const model = deps.model();
  let r;
  try {
    r = await bounded('model', limitOf(deps, 'model'), (signal) => deps.chatJSON({ model, prompt, schema, audio: { data: clip.base64, format: 'mp3' }, job, maxTokens: 12000, signal }));
  } catch (e) {
    calls.push({ job, model, cost: null, seconds: oneDecimal(limitOf(deps, 'model') / 1000), error: e.reason || 'model_failed', ...(name ? { prompt: name } : {}) });
    throw e;
  }
  calls.push({ job, model, cost: r.cost == null ? null : Math.round(r.cost * 1e5) / 1e5, seconds: oneDecimal(r.seconds || 0), error: r.error || null, ...(name ? { prompt: name } : {}) });
  if (!r.json) { const e = new Error('model_failed'); e.reason = 'model_failed'; throw e; }
  return r.json;
}

module.exports = { LIMITS, SECTION_LEAD_MS, SECTION_TAIL_MS, bounded, limitOf, clipOf, sec, sectionWindows, sectionClips, call };
