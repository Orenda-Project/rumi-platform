'use strict';

/**
 * Marking in the background: finding the rows that wait, claiming each, marking it and writing the marks once.
 *
 * A recording that arrives is parked on its task's row (lib/store.js). A sweep looks for parked rows, and for each one
 * that is ready: claims it, marks it (row.js scoreRow) and writes the result. The row's `ai_reason` says where it is:
 *
 *   final:sa_score_later            parked: waiting to be marked
 *   final:sa_scoring:<sweep>        claimed by one sweep, being marked now
 *   final:sa_retry:<n>              failed n times in a way worth another try (three tries in all)
 *   final:sa_wait_bank:<n>          a task the test file does not have: tried again 1, 2, 4 … minutes apart (an hour at
 *                                   most), failed for good only after 24 hours, so a newer test file heals it
 *   final:sa_score_failed:<reason>  failed for good
 *   (null, with ai_status 'scored') marked
 *
 * A claim names its SWEEP (this process's id plus the sweep's own number), and a row is only ever changed by comparing
 * first: claimed only if it still says what the sweep read, marks written only while it still carries that sweep's
 * claim. So two sweeps never mark one row, and a sweep that gave up at its time limit never overwrites another's work:
 * its claims go stale (2 minutes) and are taken again. At most JUGNU_SCORE_MAX_INFLIGHT rows are being marked at once.
 *
 * Nothing runs unless marking is possible: a model key and ffmpeg (status() says which is missing). Without them every
 * row simply stays parked, and is marked by the first kick after they are there.
 *
 *   status()            { ready, missing, model }
 *   kick(sessionId)     mark that session's waiting rows now, in the background; never throws
 *   retry(sessionId)    put that session's failed rows back to waiting, then kick
 *   kickAll()           the same for every session
 *   idle()              resolves when no marking is running
 *   start() / stop()    a sweep of every session every 20 s (rows that were waiting on something, or parked before a
 *                       restart); the timer never keeps the process alive. The first kick that can mark starts it
 *                       (unless the library was made with scoring.autoSweep false); call start() at boot to also pick
 *                       up what was parked before a restart
 */

const env = require('../env');
const { hasAudio, resultOf, oneDecimal } = require('./util');
const { LIMITS, limitOf } = require('./calls');
const { passageOf, isMcq, SUMS } = require('./rules');
const { scoreRow, ready } = require('./row');
const { modelFor } = require('../scoring/models');

const PARKED = 'final:sa_score_later';
const SCORING = 'final:sa_scoring';
const RETRY = 'final:sa_retry:';
const FAILED = 'final:sa_score_failed:';
const WAIT_BANK = 'final:sa_wait_bank:';
const BANK_CAP_MS = 24 * 3600 * 1000;
const SA_MARK = 'sa-battery';
const MAX_ATTEMPTS = 3;
const STALE_CLAIM_MS = 2 * 60 * 1000;
const INTERVAL_MS = 20 * 1000;
const PER_TICK = 8;   // rows claimed per sweep, marked side by side: one child's spoken tasks in about a minute
const SKIP_LOG_MS = 60 * 1000;
const TASK_RE = /^[a-z]{2}\.[a-z0-9_]{1,40}$/;
// Rows marked at once in the process. A row takes 10-20 s (one read of the file, ffmpeg, 1-N model calls), so 24 at
// once is several children a minute while bounding the ffmpeg processes and the calls to the model provider.
const MAX_INFLIGHT_DEFAULT = 24;
const MAX_PASSES = 200;         // how many sweeps one kick may run in a row (each must have marked or failed a row)
const RETRY_DELAY_MS = 5000;    // the pause before a failed row's next try

function attemptOf(reason, prefix = RETRY) {
  const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(reason || ''));
  return m ? Number(m[1]) : 0;
}
const bankBackoffMs = (n) => Math.min(2 ** (n - 1), 60) * 60 * 1000;
/** How long a row at wait n has waited in all (the backoffs 1..n). */
const bankWaitedMs = (n) => { let t = 0; for (let k = 1; k <= n; k += 1) t += bankBackoffMs(k); return t; };

/** What to write on a row after an attempt: the marks, another try, or failed for good. */
function finishPatch(row, got) {
  if (got.ok) return { ai_marks: got.marks, ai_status: 'scored', ai_reason: null, ai_scored_at: new Date().toISOString() };
  if (got.retry && got.reason === 'task_not_in_bank') {
    const waited = attemptOf(row.ai_reason, WAIT_BANK);
    if (bankWaitedMs(waited) >= BANK_CAP_MS) return { ai_reason: `${FAILED}${got.reason}` };
    return { ai_reason: `${WAIT_BANK}${waited + 1}`, updated_at: new Date().toISOString() };   // the backoff runs from now
  }
  const n = attemptOf(row.ai_reason) + 1;
  return { ai_reason: got.retry && n < MAX_ATTEMPTS ? `${RETRY}${n}` : `${FAILED}${got.reason}` };
}

/**
 * Where one row's marking stands, for a results page: { state, why } with state 'done' | 'failed' | 'scoring' |
 * 'waiting' | null (a row the marker has nothing to do with).
 */
function stateOf(row) {
  const reason = String(row.ai_reason || '');
  if (row.ai_marks) return row.ai_marks.version === 'sa-marks-v1' ? { state: 'done', why: null } : null;
  if (!reason.startsWith('final:sa_')) return null;
  if (reason.startsWith(FAILED)) return { state: 'failed', why: reason.slice(FAILED.length) || 'failed' };
  if (reason.startsWith(SCORING)) return { state: 'scoring', why: null };
  return { state: 'waiting', why: reason.startsWith(WAIT_BANK) ? 'task_not_in_test_file' : null };
}

function createScorer({ store, batteries, env: environment, switches, log, deps: given = {}, retryDelayMs = RETRY_DELAY_MS, autoSweep = true } = {}) {
  const nowOf = () => new Date();
  const base = () => ({ phoneBattery: batteries.phoneBattery, fileOf, media: mediaOf(), env: environment, ...given });

  /** Where a recording's file is, from its key (keys are made in lib/sink.js: the last part is the file's name). */
  function fileOf(key) {
    const m = /^jugnu\/([A-Za-z0-9_-]{6,64})\/[a-f0-9]{32}\/([A-Za-z0-9_.-]+)$/.exec(String(key || ''));
    if (!m || m[2].startsWith('.')) return null;
    return store.audioFile(m[1], m[2]);
  }

  let media = null;
  const mediaOf = () => { if (!media) media = require('../scoring/media')({ env: environment }); return media; }; // eslint-disable-line global-require

  /** Can recordings be marked now, and if not, what is missing. */
  function status() {
    const model = typeof given.model === 'function' ? given.model() : modelFor(environment);
    if (env.scoringOff(environment)) return { ready: false, missing: [], model, off: true };
    const missing = [];
    if (!given.chatJSON && !env.get(environment, 'key')) missing.push('OPENROUTER_API_KEY');
    if (!given.clipOf && !mediaOf().available()) missing.push('ffmpeg');
    // what the provider said the last time it was asked (a refused key, no credit, an unknown model), or nothing
    const problem = given.chatJSON ? null : require('../scoring/llm').lastProblem(environment); // eslint-disable-line global-require
    return { ready: missing.length === 0, missing, model, ...(problem ? { problem } : {}) };
  }
  const isOn = () => status().ready;

  // this process's id; each sweep claims with its own token (PROC + the sweep's number); `swept` turns true after the
  // first full sweep
  const bootId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const PROC = bootId();
  let sweepNo = 0;
  let swept = false;
  const nextToken = () => { sweepNo += 1; return `${SCORING}:${PROC}${sweepNo.toString(36)}`; };
  const isOwn = (reason) => String(reason || '').startsWith(`${SCORING}:${PROC}`);
  // the tokens of this process's sweeps still inside their time limit: their rows are never taken by another sweep here
  const LIVE = new Set();
  // the rows this process is marking right now (claimed, not yet settled), one entry per row
  const INFLIGHT = new Set();
  const maxInflight = () => env.maxInflight(environment, MAX_INFLIGHT_DEFAULT);

  // ------------------------------------------------------------------ reading the rows

  /** The rows that may be marked now: parked, due for another try, or left behind by a sweep that died. */
  function candidates({ sessionId = null, now = new Date(), afterBoot = false } = {}) {
    // the sweep that runs on its own leaves old recordings alone; a kick for one session has no such limit
    const since = sessionId ? null : new Date(now.getTime() - env.sinceHours(environment) * 3600 * 1000).toISOString();
    // a session none of whose rows was written since then is not even opened
    const ids = sessionId ? [sessionId] : store.sessionIds().filter((id) => store.rowsTouchedAt(id) >= Date.parse(since));
    const data = ids.flatMap((id) => store.listRows(id))
      .filter((r) => !r.ai_marks && r.ai_status === 'failed' && String(r.ai_reason || '').startsWith('final:sa_'))
      .filter((r) => !since || String(r.updated_at) >= since)
      .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))
      .slice(0, 50);
    const nowMs = now.getTime();
    return data.filter((r) => {
      // the tapped story questions have no recording; the store parks them only for their reading floor, so a parked
      // one is admitted whatever the switch reads now (turning it off never strands a row)
      const tapMcq = isMcq(r.block) && !hasAudio(r);
      if (!TASK_RE.test(String(r.block || '')) || !(hasAudio(r) || tapMcq)) return false;
      if (r.ai_reason === PARKED || r.ai_reason.startsWith(RETRY)) return true;
      if (r.ai_reason.startsWith(WAIT_BANK)) return nowMs - Date.parse(r.updated_at || 0) >= bankBackoffMs(attemptOf(r.ai_reason, WAIT_BANK));
      if (!r.ai_reason.startsWith(SCORING) || LIVE.has(r.ai_reason)) return false;
      // a claim left by another process (one that died) is taken at once on the first sweep; this process's own (a
      // sweep that gave up) only once stale
      return (afterBoot && !isOwn(r.ai_reason)) || nowMs - Date.parse(r.updated_at || 0) > STALE_CLAIM_MS;
    });
  }

  /** By task: each row's asked question ids ([] for a row that asked nothing), so a story finds its own questions row. */
  function askedByOf(sessionId) {
    const out = new Map();
    for (const r of store.listRows(sessionId)) {
      const res = resultOf(r);
      out.set(r.block, [...(out.get(r.block) || []), ...(res && Array.isArray(res.asked) ? res.asked : [])]);
    }
    return out;
  }

  /**
   * Each recorded story of the session → { stopped (its marks say the first-line rule stopped it), pending (parked or
   * being marked: no marks yet), attempted }. A story that failed for good is neither. Stories only: a marked row by
   * its marks' kind, an unmarked one by having a questions row (`<story>_comp…`) in the session; were every parked row
   * in this map, each row would wait on its own marks and nothing would ever be marked.
   */
  function passagesOf(sessionId) {
    const data = store.listRows(sessionId);
    const out = new Map();
    const followed = new Set((data || []).map((r) => r.block).filter((b) => passageOf(b) !== b).map(passageOf));
    // the stories a tapped-questions row follows
    const byMcq = new Set((data || []).map((r) => r.block).filter(isMcq).map(passageOf));
    for (const r of data || []) {
      const m = r.ai_marks;
      const kind = m && m.detail ? m.detail.kind : null;
      if (m ? kind !== 'passage' : !followed.has(r.block)) continue;
      const reason = String(r.ai_reason || '');
      const pending = !m && reason.startsWith('final:sa_') && !reason.startsWith(FAILED);
      // a tapped-questions row's story is awaited before its recording has arrived too (not parked yet), so those
      // questions are never marked ahead of the marks their floor reads; ready() bounds that wait by the session's end
      const unparked = !m && !pending && byMcq.has(r.block) && !reason.startsWith(FAILED) && r.ai_status !== 'failed';
      if (m || pending || unparked) out.set(r.block, { stopped: Boolean(m && m.detail.stopped_by_rule), pending: pending || unparked, attempted: m && Number.isFinite(Number(m.attempted)) ? Number(m.attempted) : null, ...(unparked ? { unparked: true } : {}) });
    }
    return out;
  }

  /**
   * The session's adding and taking-away rows (ma.add2i, ma.sub2i) → { known (the child took them and they have marks
   * or are being marked), pending (one still has no marks), right (any item right) }. Failed for good: not known.
   */
  function sumsOf(sessionId) {
    const rows = store.listRows(sessionId).filter((r) => SUMS.includes(r.block));
    const live = rows.filter((r) => r.ai_marks || (String(r.ai_reason || '').startsWith('final:sa_') && !String(r.ai_reason).startsWith(FAILED)));
    return {
      known: live.length > 0,
      pending: live.some((r) => !r.ai_marks),
      right: live.some((r) => r.ai_marks && Number(r.ai_marks.correct) > 0),
    };
  }

  // ------------------------------------------------------------------ changing a row, only by comparing first

  /** One sweep marks one row: the claim lands only if the row still says what this sweep read. */
  function claim(row, token) {
    const won = store.updateRowIf(row.session_id, row.block,
      (r) => r.ai_status === 'failed' && r.ai_reason === row.ai_reason && !r.ai_marks,
      { ai_reason: token, updated_at: new Date().toISOString() });
    return Boolean(won);
  }

  /** The result of an attempt, written only while the row still carries the token it was claimed with. */
  function finish(row, got, token) {
    const patch = finishPatch(row, got);
    return Boolean(store.updateRowIf(row.session_id, row.block, (r) => r.ai_reason === token && !r.ai_marks, patch));
  }

  // ------------------------------------------------------------------ a sweep

  let running = null;   // the running sweep of every session, null when none
  let skipLogged = 0;

  async function sweepOnce({ sessionId = null, now = nowOf(), deps = {} } = {}) {
    if (!isOn()) return { skipped: 'off' };
    if (running && !sessionId) {
      if (Date.now() - skipLogged >= SKIP_LOG_MS) {
        skipLogged = Date.now();
        log.info('jugnu.sweep_skipped', { reason: 'running', running_s: oneDecimal((Date.now() - running.at) / 1000) });
      }
      return { skipped: 'running' };
    }
    const me = { at: Date.now() };
    if (!sessionId) running = me;
    // this sweep's own claim token: a sweep that gives up never touches another sweep's claims or marks
    const ctx = { token: nextToken(), abandoned: false, live: LIVE };
    ctx.live.add(ctx.token);
    const out = { found: 0, scored: 0, failed: 0, waiting: 0 };
    const at = { stage: 'start' };
    const all = { ...base(), ...deps };
    let deadline = null;
    const late = new Promise((resolve) => {
      deadline = setTimeout(() => resolve('timeout'), limitOf(all, 'sweep'));
      if (deadline.unref) deadline.unref();
    });
    try {
      const done = await Promise.race([sweepBody({ sessionId, now, deps: all, out, at, ctx }), late]);
      if (done === 'timeout') {
        // the body still runs: it claims nothing more, its late writes do not land, and its claims (this sweep's token
        // only) are taken again once stale; every other sweep's claims and marks are untouched
        ctx.abandoned = true;
        ctx.live.delete(ctx.token);
        log.error('jugnu.sweep_timeout', { stage: at.stage, after_s: oneDecimal(limitOf(all, 'sweep') / 1000), session: Boolean(sessionId), ...out });
        return { ...out, timeout: at.stage };
      }
      return out;
    } catch (e) {
      log.error('jugnu.sweep_failed', { error: e.message, stage: at.stage });
      return out;
    } finally {
      clearTimeout(deadline);
      ctx.live.delete(ctx.token);
      if (!sessionId && running === me) { running = null; swept = true; }
    }
  }

  async function sweepBody({ sessionId, now, deps, out, at, ctx }) {
    at.stage = 'switch';
    const on = switches();
    const stopRules = on.stopRules === true;
    const mcqFloor = on.mcqFloor === true;
    at.stage = 'candidates';
    const rows = candidates({ sessionId, now, afterBoot: !swept });
    out.found = rows.length;
    const sessions = new Map();
    const claimed = [];
    const slots = INFLIGHT;
    for (const row of rows) {
      if (claimed.length >= PER_TICK || ctx.abandoned) break;
      if (slots.size >= maxInflight()) { out.capped = true; break; }
      if (!sessions.has(row.session_id)) {
        at.stage = 'session';
        const had = store.getSession(row.session_id);
        const s = had ? { id: had.id, grade: had.grade, form: had.form, item_bank_version: had.item_bank_version, status: had.status, finished_at: had.finished_at, client_finished_at: had.client_finished_at } : null;
        if (s) { s.askedBy = askedByOf(row.session_id); s.asked = [...s.askedBy.values()].flat(); s.variantWait = on.variantWait === true; }
        if (s) s.lastWordFromRecording = on.coachLastWord === true;
        if (s && stopRules) { s.stopRules = true; s.passages = passagesOf(row.session_id); s.sums = sumsOf(row.session_id); }
        // the tapped story questions read their story's marks (the reading floor), stop rules or not; a parked one in
        // the queue is proof the switch was on when it arrived, so its session waits the same way
        const parkedMcq = rows.some((r) => r.session_id === row.session_id && isMcq(r.block) && !hasAudio(r));
        if (s && (mcqFloor || parkedMcq)) { s.mcqFloor = true; if (!s.passages) s.passages = passagesOf(row.session_id); }
        sessions.set(row.session_id, s);
      }
      const session = sessions.get(row.session_id);
      if (!session || session.item_bank_version !== SA_MARK) continue;
      if (!ready(row, session, now.getTime(), { load: deps.phoneBattery, clipWaitMs: env.clipWaitMs(environment) })) { out.waiting += 1; continue; }
      const had = { ...row }; // the reason before the claim: the retry count lives in it
      at.stage = 'claim';
      // the slot is taken before the claim, so two sweeps cannot both pass the cap
      if (ctx.abandoned) break;
      if (slots.size >= maxInflight()) { out.capped = true; break; }
      const slot = { block: had.block };
      slots.add(slot);
      let won = false;
      try { won = claim(had, ctx.token); } finally { if (!won) slots.delete(slot); }
      if (!won) continue;
      claimed.push({ had, session, slot });
    }
    at.stage = 'score';
    await Promise.all(claimed.map(async ({ had, session, slot }) => {
      try {
        const got = await scoreRow(had, session, { ...deps, stopRules, letterGate: on.letterGate, lastWordFromRecording: session.lastWordFromRecording === true, noEchoUr: on.noEchoUr, childOnlyAnswer: on.childOnlyAnswer, ceiling: on.ceiling, wordsPrompt: on.wordsPrompt, storyMinute: on.storyMinute });
        if (ctx.abandoned) {
          // this sweep gave up at its time limit: the row is taken again once its claim is stale
          log.info('jugnu.late_result_dropped', { block: had.block, ok: got.ok });
          return;
        }
        finish(had, got, ctx.token);
        if (got.ok) out.scored += 1; else out.failed += 1;
        log.info('jugnu.scored', { block: had.block, ok: got.ok, reason: got.ok ? null : got.reason, cost_usd: got.ok ? got.marks.meta.cost_usd : null });
      } finally {
        slots.delete(slot);
      }
    }));
    at.stage = 'done';
    return out;
  }

  // ------------------------------------------------------------------ kicks

  const work = new Set();          // the promises of the kicks that are running
  const lanes = new Map();         // sessionId (or '*') → { again }: one kick at a time per session

  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  /** Sweeps for one session (null: all) until a sweep changes nothing: a failed row's next try, questions after their story. */
  async function drain(sessionId) {
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      const out = await sweepOnce({ sessionId });
      if (out.skipped || out.timeout) return;
      if (!(out.scored + out.failed)) return;
      if (out.failed && retryDelayMs > 0) await sleep(retryDelayMs);
    }
  }

  function lane(key, sessionId) {
    const had = lanes.get(key);
    if (had) { had.again = true; return; }
    const mine = { again: false };
    lanes.set(key, mine);
    const run = (async () => {
      try {
        do { mine.again = false; await drain(sessionId); } while (mine.again);
      } catch (e) {
        log.error('jugnu.kick_failed', { error: String((e && e.message) || e).slice(0, 200) });
      } finally {
        lanes.delete(key);
      }
    })();
    work.add(run);
    run.finally(() => work.delete(run));
  }

  /** Mark this session's waiting rows now. Never awaited by the caller, never throws; nothing happens when marking is off. */
  function kick(sessionId) {
    try {
      if (!store.validId(sessionId) || !isOn()) return;
      // some rows wait on something that only time brings (a last clip, a story's marks): the sweep that runs on its
      // own comes back for them, so it is started with the first kick
      if (autoSweep) start();
      lane(sessionId, sessionId);
    } catch (e) {
      log.error('jugnu.kick_failed', { error: String((e && e.message) || e).slice(0, 200) });
    }
  }

  /**
   * Try again the rows of a session that ended as "could not be marked" (three tries used up): each goes back to
   * waiting and the session is marked now. For a person pressing "try again" after fixing what was wrong (a refused
   * key, no credit, no connection). A row that has marks is never touched. → how many rows went back to waiting.
   */
  function retry(sessionId) {
    try {
      if (!store.validId(sessionId)) return 0;
      const failed = (r) => !r.ai_marks && String(r.ai_reason || '').startsWith(FAILED);
      let n = 0;
      for (const r of store.listRows(sessionId)) {
        if (failed(r) && store.updateRowIf(sessionId, r.block, failed, { ai_status: 'failed', ai_reason: PARKED })) n += 1;
      }
      kick(sessionId);
      return n;
    } catch (e) {
      log.error('jugnu.kick_failed', { error: String((e && e.message) || e).slice(0, 200) });
      return 0;
    }
  }

  /** The same for every session that has rows waiting (after a key was added, say). */
  function kickAll() {
    try {
      if (!isOn()) return;
      for (const s of store.listSessions()) kick(s.id);
    } catch (e) {
      log.error('jugnu.kick_failed', { error: String((e && e.message) || e).slice(0, 200) });
    }
  }

  /** Resolves when no marking is running. */
  async function idle() {
    while (work.size) await Promise.all([...work]);
  }

  const busy = (sessionId) => lanes.has(sessionId) || lanes.has('*');

  let timer = null;
  /** Starts the sweep of every session, every 20 s. → false when it was already running. */
  function start() {
    if (timer) return false;
    const tick = () => { try { if (isOn() && !lanes.has('*')) lane('*', null); } catch (_) { /* the next tick tries again */ } };
    timer = setInterval(tick, INTERVAL_MS);
    if (timer.unref) timer.unref();
    const first = setTimeout(tick, 5000);
    if (first.unref) first.unref();
    log.info('jugnu.sweep_started', { every_s: INTERVAL_MS / 1000 });
    return true;
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  /**
   * Marks one audio file as one task, outside any session: for trying a recording, a prompt or a model by hand.
   * `result` is what the phone would have recorded beside it (cells reached, time used, the last word tapped …).
   * The rules that read other rows of a session (questions after their story, times tables after the sums) cannot
   * apply to a lone file. Never throws: { ok: true, marks } | { ok: false, reason, retry }.
   */
  function scoreFile({ file, taskId, form, grade = 3, lang = null, result = {}, deps = {} } = {}) {
    const on = switches();
    const row = {
      id: 'file', session_id: 'file', block: taskId, lang, response_mode: 'record', audio_r2_key: 'file', audio_r2_keys: null,
      responses: [{ kind: 'result', mode: 'record', ...result }],
    };
    const session = { id: 'file', grade, form, item_bank_version: SA_MARK, variantWait: false };
    return scoreRow(row, session, {
      ...base(), fileOf: () => file, stopRules: on.stopRules, letterGate: on.letterGate, lastWordFromRecording: on.coachLastWord === true, noEchoUr: on.noEchoUr,
      childOnlyAnswer: on.childOnlyAnswer, ceiling: on.ceiling, wordsPrompt: on.wordsPrompt, storyMinute: on.storyMinute, ...deps,
    });
  }

  return { status, kick, retry, kickAll, idle, busy, start, stop, sweepOnce, candidates, fileOf, stateOf, scoreFile, scoreRow: (row, session, deps = {}) => scoreRow(row, session, { ...base(), ...deps }) };
}

module.exports = createScorer;
Object.assign(module.exports, { PARKED, SCORING, RETRY, FAILED, WAIT_BANK, MAX_ATTEMPTS, LIMITS, finishPatch, bankBackoffMs, attemptOf, stateOf });
