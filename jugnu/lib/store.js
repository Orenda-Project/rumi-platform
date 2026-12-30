'use strict';

/**
 * Where a test is kept: plain files, one folder per session.
 *
 *   <dataDir>/sessions/<id>/session.json     the session: who and what, its state, the phone's sync state (device)
 *   <dataDir>/sessions/<id>/events.jsonl     every event the page sent, one JSON per line, only ever added to
 *   <dataDir>/sessions/<id>/rows/<task>.json one row per task: what the phone recorded for it (`responses`), how the
 *                                            child answered (`response_mode`), its recordings (`audio_r2_key` for one
 *                                            recording of the whole task, `audio_r2_keys` for one per spoken answer),
 *                                            and its marks (`ai_marks`) with where the marking stands (`ai_status`,
 *                                            `ai_reason`)
 *   <dataDir>/sessions/<id>/audio/…          the recordings
 *   <dataDir>/sessions/<id>/uploads.json     the upload keys given out for this session
 *
 * A row has the same fields, under the same names, as the database row this was ported from, so the marking code reads
 * it unchanged. Every file is written whole and renamed into place. Everything is done with synchronous file calls, so
 * within one process two writes never interleave; run one server per data folder.
 *
 * Idempotent, because the page sends a batch again until it is acknowledged: a row whose marks are written is never
 * touched again, an event is kept once (by its sequence number), and the last sequence number only grows.
 * A recording nobody has marked yet is parked: ai_status 'failed' with ai_reason 'final:sa_score_later'. That is not an
 * error; it is the state the marker (score/sweep.js) looks for.
 * The functions ported from the database store never throw: { ok: true, … } | { ok: false, reason }.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ensureDir, writeJson, readJson } = require('./files');
const { keepEvents } = require('./events');
const { PHONE_SCORER, phoneMarks } = require('./marks');

// The append-only events file of one session never grows past this (a full test is well under 1 MB).
const MAX_EVENTS_BYTES = 8 * 1024 * 1024;
const SESSION_RE = /^[A-Za-z0-9_-]{6,64}$/;
const TASK_RE = /^[a-z]{2}\.[a-z0-9_]{1,40}$/;
const PARKED = 'final:sa_score_later';
const SA_MARK = 'sa-battery';             // what kind of test a session is: the one a child takes alone on a phone
const SA_SCORER_MARKS = 'sa-marks-v1';    // the version the marker writes on its marks (score/ VERSION)
const MODES = ['tap', 'keypad', 'keyboard', 'record', 'oral'];
// vw / vh / dpr: the phone's screen (CSS px, whole; pixel ratio to 2 decimals)
const DEVICE_FIELDS = ['ua', 'bundle_v', 'offline', 'skew_ms', 'mic_ok', 'mic_rms', 'persisted', 'voice', 'vw', 'vh', 'dpr'];
// the story's questions answered by tapping one of four
const MCQ_RE = /\.story_mcq_w3$/;

const hasAudio = (r) => Boolean(r.audio_r2_key || (Array.isArray(r.audio_r2_keys) && r.audio_r2_keys.length));

/**
 * A spoken task whose answers have arrived but whose recording is still on the phone. Never one that cannot have a
 * recording: skipped by the page (skipped_*), no microphone, audio not kept, a recorder that never opened
 * (recorded: false), or a spoken-answer task with nothing attempted.
 */
function audioWaiting(r) {
  if (!['record', 'oral'].includes(r.response_mode) || hasAudio(r)) return false;
  const result = (Array.isArray(r.responses) && r.responses.find((x) => x && x.kind === 'result')) || null;
  if (!result) return false;
  const reason = typeof result.stop_reason === 'string' ? result.stop_reason : '';
  if (reason.startsWith('skipped_') || reason === 'mic_unavailable' || result.audio === 'not_kept') return false;
  if (result.recorded === false) return false; // the page says the recorder never opened
  return !(r.response_mode === 'oral' && result.attempted === 0);
}

function createStore({ dataDir, now = () => new Date() } = {}) {
  const root = path.join(dataDir, 'sessions');
  const dirOf = (id) => path.join(root, id);
  const sessionFile = (id) => path.join(dirOf(id), 'session.json');
  const rowsDir = (id) => path.join(dirOf(id), 'rows');
  const rowFile = (id, block) => path.join(rowsDir(id), `${block}.json`);
  const eventsFile = (id) => path.join(dirOf(id), 'events.jsonl');
  const uploadsFile = (id) => path.join(dirOf(id), 'uploads.json');
  const audioDir = (id) => path.join(dirOf(id), 'audio');
  const iso = (d = now()) => new Date(d).toISOString();

  // Rows are stamped with a clock that never repeats, so the rows of one batch keep the order the page listed them in.
  let lastStamp = 0;
  const stamp = () => { lastStamp = Math.max(now().getTime(), lastStamp + 1); return new Date(lastStamp).toISOString(); };

  // ------------------------------------------------------------------ sessions

  const validId = (id) => typeof id === 'string' && SESSION_RE.test(id);

  function getSession(id) {
    if (!validId(id)) return null;
    const s = readJson(sessionFile(id));
    return s && s.id === id ? s : null;
  }

  function saveSession(session) {
    writeJson(sessionFile(session.id), session);
    return session;
  }

  /** A new session, or the one already there under this id (the page may ask twice). */
  function createSession({ id, child, form, lang, block, mode }) {
    const had = getSession(id);
    if (had) return had;
    const at = iso();
    return saveSession({
      id,
      child,
      grade: child.grade,
      form,
      lang,
      mode,
      item_bank_version: SA_MARK,
      status: 'in_progress',
      admin_mode: null,
      started_at: at,
      finished_at: null,
      client_started_at: null,
      client_finished_at: null,
      synced_at: null,
      device: block ? { block } : {},
      timings: {},
      upload_secret: crypto.randomBytes(16).toString('hex'),
      created_at: at,
    });
  }

  /** Every session's id (the folder names), without opening any session. */
  function sessionIds() {
    try { return fs.readdirSync(root).filter(validId); } catch (_) { return []; }
  }

  /** When a row of the session was last written (ms), from its rows folder; 0 when it has none. */
  function rowsTouchedAt(id) {
    try { return fs.statSync(rowsDir(id)).mtimeMs; } catch (_) { return 0; }
  }

  function listSessions() {
    const names = sessionIds();
    return names.map(getSession).filter(Boolean)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(a.id).localeCompare(String(b.id)));
  }

  /** Removes the session's whole folder, recordings included. → true only when there was one and it is gone now. */
  function removeSession(id) {
    if (!validId(id) || !fs.existsSync(dirOf(id))) return false;
    fs.rmSync(dirOf(id), { recursive: true, force: true, maxRetries: 3 });
    return !fs.existsSync(dirOf(id));
  }

  function setSessionStatus(sessionId, status) {
    const s = getSession(sessionId);
    if (!s) return { ok: false, reason: 'no_session' };
    s.status = status;
    if (status !== 'in_progress') s.finished_at = iso();
    saveSession(s);
    return { ok: true, session: s };
  }

  /** When something first happened in the session (a part started, the phone was handed over …): the first time wins. */
  function recordTiming(sessionId, key, at = now()) {
    const s = getSession(sessionId);
    if (!s) return { ok: false, reason: 'no_session' };
    const timings = { ...(s.timings || {}) };
    if (timings[key]) return { ok: true, timings };
    timings[key] = iso(at);
    saveSession({ ...s, timings });
    return { ok: true, timings };
  }

  // ------------------------------------------------------------------ rows

  function listRows(sessionId) {
    if (!validId(sessionId)) return [];
    let names = [];
    try { names = fs.readdirSync(rowsDir(sessionId)); } catch (_) { return []; }
    return names.filter((n) => n.endsWith('.json') && TASK_RE.test(n.slice(0, -5))).sort()
      .map((n) => readJson(path.join(rowsDir(sessionId), n))).filter(Boolean);
  }

  function getRow(sessionId, block) {
    if (!validId(sessionId) || !TASK_RE.test(String(block || ''))) return null;
    return readJson(rowFile(sessionId, block));
  }

  /** The row for a task, made if missing. */
  function rowFor(sessionId, block) {
    const had = getRow(sessionId, block);
    if (had) return { ok: true, row: had };
    if (!getSession(sessionId) || !TASK_RE.test(String(block || ''))) return { ok: false, reason: 'no_session' };
    const at = stamp();
    const row = {
      id: crypto.randomUUID(), session_id: sessionId, block, lang: null, response_mode: null, responses: [], audio_r2_key: null, audio_r2_keys: null,
      ai_status: 'pending', ai_reason: null, ai_marks: null, ai_model_versions: null, ai_scored_at: null, created_at: at, updated_at: at,
    };
    ensureDir(rowsDir(sessionId));
    writeJson(rowFile(sessionId, block), row);
    return { ok: true, row };
  }

  /** A change to a row. Marks are written once: a row that has them keeps them, whatever the change says. */
  function updateRow(sessionId, block, patch, { touch = true } = {}) {
    const row = getRow(sessionId, block);
    if (!row) return { ok: false, reason: 'no_row' };
    const next = { ...row, ...patch };
    if (row.ai_marks) next.ai_marks = row.ai_marks;
    if (touch && !('updated_at' in patch)) next.updated_at = stamp();
    writeJson(rowFile(sessionId, block), next);
    return { ok: true, row: next };
  }

  /**
   * A change that lands only while the row still says what the caller last saw: `when(row)` is asked first, on the row
   * as it is on disk now. This is how one sweep of the marker claims a row, and how it writes the marks only while the
   * row still carries its claim. → the new row, or null when the row has moved on.
   */
  function updateRowIf(sessionId, block, when, patch) {
    const row = getRow(sessionId, block);
    if (!row || !when(row)) return null;
    const next = { ...row, ...patch };
    if (row.ai_marks) next.ai_marks = row.ai_marks;
    writeJson(rowFile(sessionId, block), next);
    return next;
  }

  // ------------------------------------------------------------------ the page's batches

  /**
   * One part's result from the phone: [{ task_id, scored_on, answers[], … }]. A tap or keypad result the phone marked
   * is stored with those marks. With `mcqFloor`, the story's questions answered by tapping are not marked here (marks
   * are written once): the row is parked for the marker, which checks how far the story was read first; one with too
   * few questions presented to rate (unrated) is marked from the phone as usual.
   */
  function putResults(sessionId, results, lang, { mcqFloor = false } = {}) {
    for (const r of results) {
      const got = rowFor(sessionId, r.task_id);
      if (!got.ok) return got;
      if (got.row.ai_marks) continue;
      const { answers, ...summary } = r;
      const responses = [{ kind: 'result', ...summary }, ...(Array.isArray(answers) ? answers : []).map((a) => ({ kind: 'answer', ...a }))];
      const patch = { responses, lang: lang || null, ...(MODES.includes(r.mode) ? { response_mode: r.mode } : {}) };
      const marks = r.scored_on === 'phone' ? phoneMarks(r) : null;
      if (marks && r.mode === 'tap' && r.unrated !== true && MCQ_RE.test(String(r.task_id || '')) && mcqFloor) {
        Object.assign(patch, { ai_status: 'failed', ai_reason: PARKED });
        const parked = updateRow(sessionId, r.task_id, patch);
        if (!parked.ok) return parked;
        continue;
      }
      if (marks) {
        Object.assign(patch, { ai_marks: marks, ai_status: 'scored', ai_model_versions: { scorer: PHONE_SCORER }, ai_scored_at: iso() });
      }
      const out = updateRow(sessionId, r.task_id, patch);
      if (!out.ok) return out;
    }
    return { ok: true };
  }

  /**
   * The phone's sync state on the session. Each batch's device fields replace the stored ones (the last batch wins: ua,
   * dpr, the mic check, …), except the screen: vw is the narrowest CSS width any batch of this session was drawn in
   * (the MIN) and vh the tallest CSS height (the MAX), so a phone turned on its side never widens the record.
   * last_seq only grows; block is kept once set.
   */
  function markSynced(sessionId, { lastSeq, clientStartedAt, clientFinishedAt, device, block, events } = {}) {
    const s = getSession(sessionId);
    if (!s) return { ok: false, reason: 'no_session' };
    const dev = { ...(s.device || {}) };
    for (const f of DEVICE_FIELDS) if (device && device[f] !== undefined) dev[f] = device[f];
    // the screen: the narrowest width and the tallest height of every batch so far (s.device holds the earlier ones)
    const was = s.device || {};
    if (device && Number.isFinite(device.vw) && Number.isFinite(was.vw)) dev.vw = Math.min(was.vw, device.vw);
    if (device && Number.isFinite(device.vh) && Number.isFinite(was.vh)) dev.vh = Math.max(was.vh, device.vh);
    if (Number.isInteger(lastSeq) && !(dev.last_seq >= lastSeq)) dev.last_seq = lastSeq;
    if (block && !dev.block) dev.block = block;
    if (Array.isArray(events) && events.length) dev.events = keepEvents(dev.events, events);
    saveSession({
      ...s,
      admin_mode: s.admin_mode || 'coach_present',
      synced_at: iso(),
      device: dev,
      ...(clientStartedAt && !s.client_started_at ? { client_started_at: clientStartedAt } : {}),
      ...(clientFinishedAt && !s.client_finished_at ? { client_finished_at: clientFinishedAt } : {}),
    });
    return { ok: true, device: dev };
  }

  /** Every event of a batch, added to the session's append-only file; an event already there (same seq) is not added. */
  function appendEvents(sessionId, events) {
    if (!getSession(sessionId) || !events.length) return { ok: true, added: 0 };
    const seen = new Set();
    let text = '';
    try { text = fs.readFileSync(eventsFile(sessionId), 'utf8'); } catch (_) { text = ''; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { seen.add(JSON.parse(line).seq); } catch (_) { /* a line cut short by a crash: passed over */ }
    }
    // a whole test logs a few thousand events; past this the file is left as it is (the results do not need it)
    if (text.length > MAX_EVENTS_BYTES) return { ok: true, added: 0, full: true };
    const fresh = [];
    for (const e of events) if (!seen.has(e.seq)) { seen.add(e.seq); fresh.push(e); }
    if (fresh.length) {
      const sep = text && !text.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(eventsFile(sessionId), `${sep}${fresh.map((e) => JSON.stringify(e)).join('\n')}\n`, { mode: 0o600 });
    }
    return { ok: true, added: fresh.length };
  }

  // ------------------------------------------------------------------ recordings

  /**
   * A recording for a task (itemId: one spoken answer of several), parked until it is marked. A task that has its
   * marks is frozen and takes no new recording. The one exception, with a clip wait set (`lateClips`): a spoken answer
   * that comes after the marker marked its task without it joins the row's keys (the marks stand, written once), so
   * the clip is still there to listen to.
   */
  function setAudio(sessionId, taskId, itemId, key, { lateClips = false } = {}) {
    const got = rowFor(sessionId, taskId);
    if (!got.ok) return got;
    const row = got.row;
    const patch = {};
    if (row.ai_marks) {
      const late = itemId && row.ai_marks.version === SA_SCORER_MARKS && lateClips
        && !(Array.isArray(row.audio_r2_keys) && row.audio_r2_keys.some((k) => k && k.i === itemId));
      if (!late) return { ok: false, reason: 'frozen' };
      const kept = updateRow(sessionId, taskId, { audio_r2_keys: [...row.audio_r2_keys || [], { i: itemId, key, late: true }] });
      return kept.ok ? { ok: true, late: true } : kept;
    }
    if (itemId) {
      const keys = (Array.isArray(row.audio_r2_keys) ? row.audio_r2_keys : []).filter((k) => k && k.i !== itemId);
      patch.audio_r2_keys = [...keys, { i: itemId, key }];
    } else {
      patch.audio_r2_key = key;
    }
    Object.assign(patch, { ai_status: 'failed', ai_reason: PARKED });
    return updateRow(sessionId, taskId, patch);
  }

  /** The upload keys given out for a session: { key: { task_id, item_id, content_type, expires_at, used_at } }. */
  const uploads = (sessionId) => readJson(uploadsFile(sessionId)) || {};
  const saveUploads = (sessionId, all) => writeJson(uploadsFile(sessionId), all);

  /** Where a recording's file is, from the last part of its key (already checked by the caller: no path in it). */
  const audioFile = (sessionId, name) => path.join(audioDir(sessionId), name);

  function summary(sessionId) {
    const s = getSession(sessionId);
    if (!s) return { ok: false, reason: 'no_session' };
    const rows = listRows(sessionId);
    const dev = s.device || {};
    return {
      ok: true,
      lastSeq: Number.isInteger(dev.last_seq) ? dev.last_seq : null,
      block: dev.block || null,
      tasksDone: rows.filter((r) => Array.isArray(r.responses) && r.responses.length).map((r) => r.block),
      audio: rows.filter(hasAudio).map((r) => r.block),
      audioWaiting: rows.filter(audioWaiting).map((r) => r.block),
    };
  }

  return {
    root, dirOf, audioDir, audioFile, iso,
    validId, getSession, saveSession, createSession, sessionIds, rowsTouchedAt, listSessions, removeSession, setSessionStatus, recordTiming,
    listRows, getRow, rowFor, updateRow, updateRowIf,
    putResults, markSynced, appendEvents, setAudio, uploads, saveUploads, summary,
  };
}

module.exports = createStore;
module.exports.SESSION_RE = SESSION_RE;
module.exports.TASK_RE = TASK_RE;
module.exports.PARKED = PARKED;
module.exports.SA_MARK = SA_MARK;
module.exports.hasAudio = hasAudio;
module.exports.audioWaiting = audioWaiting;
