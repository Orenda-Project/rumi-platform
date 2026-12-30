'use strict';

/**
 * Helpers shared by the library's tests: a library on a fresh temporary folder with the test battery, stand-ins for the
 * recording and the model, and the bodies the child's page sends. Nothing here needs the network, a key or ffmpeg.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');

const createJugnu = require('../../../jugnu/lib');
const { battery, FORM } = require('./battery');

const made = [];

function tmpDir(name = 'jugnu-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  made.push(dir);
  return dir;
}

/** The two language files of the test form, written into a new folder. */
function batteryDir() {
  const dir = tmpDir('jugnu-batteries-');
  for (const lang of ['en', 'ur']) fs.writeFileSync(path.join(dir, `${FORM[lang]}.json`), JSON.stringify(battery(lang)));
  return dir;
}

/** Removes every folder the helpers made (call from afterAll). */
function cleanup() {
  while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true });
}

/**
 * A library on its own data folder. `env` is the only environment it reads (empty: no key); `scoring` holds the
 * stand-ins (clipOf, chatJSON, fetch …). Log lines are collected, never printed.
 */
function make({ env = {}, scoring = {}, switches, extra = {} } = {}) {
  const dataDir = tmpDir('jugnu-data-');
  const dir = batteryDir();
  const logs = [];
  const log = { info: (event, data) => logs.push({ level: 'info', event, data }), error: (event, data) => logs.push({ level: 'error', event, data }) };
  // no pause between tries and no timer of its own: a test says when marking runs
  const jugnu = createJugnu({ dataDir, batteryDir: dir, env, log, switches, scoring: { retryDelayMs: 0, autoSweep: false, ...scoring }, ...extra });
  return { jugnu, dataDir, batteryDir: dir, env, logs };
}

let n = 0;
const newId = () => { n += 1; return `test-session-${String(n).padStart(4, '0')}`; };

/** A new session for the child "Ali" on the English file of the test form. */
function session(jugnu, over = {}) {
  const id = over.id || newId();
  return jugnu.sessions.create({ id, child: { first_name: 'Ali', grade: 2 }, form: FORM.en, lang: 'en', block: 'full', mode: 'proctored', ...over });
}

const DEVICE = { mic_ok: true, mic_rms: 0.12, vw: 360, vh: 740, dpr: 2, ua: 'test-agent', bundle_v: 'sa-core-test', voice: 'v1', persisted: true };

/** A batch body exactly as the page's sink sends it. */
function batch({ from = 0, events = [], results = [], device = DEVICE } = {}) {
  const to = events.length ? Math.max(...events.map((e) => e.seq)) : from;
  return { seqFrom: from, seqTo: to, events, results, device };
}

const ev = (seq, type, more = {}) => ({ seq, type, at: new Date(Date.UTC(2031, 0, 5, 9, 0, seq)).toISOString(), ...more });

/** A read-aloud result as the phone records it (marked later, from the recording). */
const spoken = (taskId, more = {}) => ({ task_id: taskId, mode: 'record', scored_on: 'server', time_used_ms: 30000, stop_reason: 'done', ...more });

/** A tap result the phone marked itself. */
const tapped = (taskId, more = {}) => ({
  task_id: taskId, mode: 'tap', scored_on: 'phone', correct: 2, incorrect: 1, attempted: 3, options_n: 2, per_minute: 9.5, stop_reason: 'done',
  answers: [{ item_id: `${taskId}.01`, value: 14, ok: true }, { item_id: `${taskId}.02`, value: 25, ok: false }, { item_id: `${taskId}.03`, value: 71, ok: true }],
  ...more,
});

const bytes = (size = 2048) => Buffer.alloc(size, 7);
const stream = (buf) => Readable.from([buf]);

/** Presign, upload and register one recording, as the page does; returns the three answers. */
async function sendRecording(jugnu, sessionId, taskId, { itemId, mime = 'audio/webm;codecs=opus', body = bytes() } = {}) {
  const pre = jugnu.sink.presign(sessionId, { taskId, itemId, mime, bytes: body.length }, { origin: 'http://localhost:4747' });
  if (!pre.key) return { pre };
  const up = await jugnu.sink.upload(pre.key, stream(body), { contentType: mime, contentLength: body.length });
  const reg = jugnu.sink.register(sessionId, { taskId, itemId, key: pre.key, bytes: body.length, durationMs: 30000 });
  return { pre, up, reg };
}

/** The recording stand-in: no ffmpeg, a fixed length. */
const clipOf = (durationSec = 30) => async (key) => ({ base64: 'AAAA', durationSec, key });

/** The model stand-in for the per-position tasks: the listed verdicts, in order ("c", "w" or "s"). */
const positions = (verdicts) => ({ found: true, last_attempted: verdicts.length, letters_correct: verdicts.filter((v) => v === 'c').length, items: verdicts.map((v, k) => ({ i: k + 1, heard: v === 's' ? '' : 'x', v, conf: 0.9 })) });

/** The model stand-in for a story: words 1..n marked as listed ("correct" | "wrong" | "skipped"). */
const storyWords = (verdicts) => ({ words: verdicts.map((v, k) => ({ i: k + 1, w: 'w', v })), words_correct: verdicts.filter((v) => v === 'correct').length, words_attempted: verdicts.length, notes: '' });

/** A chatJSON stand-in that records every call and answers with `reply(call)`. */
function model(reply) {
  const calls = [];
  const chatJSON = async (call) => {
    calls.push(call);
    const json = typeof reply === 'function' ? reply(call) : reply;
    return { json, cost: 0.001, seconds: 1, model: call.model, error: json ? null : 'no_json' };
  };
  return { calls, chatJSON };
}

/** A fetch stand-in that answers as the model provider does, with `reply(body)` as the message's JSON. */
function fakeFetch(reply) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const content = JSON.stringify(typeof reply === 'function' ? reply(body) : reply);
    const payload = { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { cost: 0.0012, completion_tokens: 40 } };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  };
  return { calls, fetch };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const rowFile = (dataDir, sessionId, taskId) => path.join(dataDir, 'sessions', sessionId, 'rows', `${taskId}.json`);
const readRow = (dataDir, sessionId, taskId) => readJson(rowFile(dataDir, sessionId, taskId));

module.exports = {
  make, session, batch, ev, spoken, tapped, bytes, stream, sendRecording, clipOf, positions, storyWords, model, fakeFetch,
  readJson, rowFile, readRow, tmpDir, batteryDir, cleanup, newId, DEVICE, FORM,
};
