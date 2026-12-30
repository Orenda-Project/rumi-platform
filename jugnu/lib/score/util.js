'use strict';

/** Small helpers every part of the marker shares. */

const SECONDS = 60;   // a timed task's minute

const oneDecimal = (x) => Math.round(x * 10) / 10;
const band = (c) => (c == null ? null : c >= 0.8 ? 'high' : c >= 0.5 ? 'mid' : 'low');
const conf01 = (c) => { const n = Number(c); return Number.isFinite(n) ? Math.max(0, Math.min(1, Math.round(n * 100) / 100)) : null; };
const mean = (xs) => { const v = xs.filter((x) => x != null); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null; };

/** A row's result as the phone recorded it (the entry of kind 'result' among its responses), or null. */
const resultOf = (r) => (Array.isArray(r.responses) && r.responses.find((x) => x && x.kind === 'result')) || null;
/** A row's per-answer recordings: [{ i: item id, key }]. */
const keysOf = (r) => (Array.isArray(r.audio_r2_keys) ? r.audio_r2_keys.filter((k) => k && k.key) : []);
const hasAudio = (r) => Boolean(r.audio_r2_key || keysOf(r).length);

module.exports = { SECONDS, oneDecimal, band, conf01, mean, resultOf, keysOf, hasAudio };
