'use strict';

/**
 * Jugnu's server side as a library: an early-grade reading and maths test that a child takes on a phone. The child
 * reads aloud to the phone; the recording is marked by an AI model. Everything is kept as plain files.
 *
 *   const jugnu = require('./lib')({ dataDir, batteryDir, env });
 *
 *   jugnu.sessions.create({ id, child: { first_name, grade }, form, lang, block, mode })  → session
 *   jugnu.sessions.get(id) / .list() / .remove(id)
 *   jugnu.sink.batch(sessionId, body)                 → { ackedTo }           the four calls the child's page makes,
 *   jugnu.sink.presign(sessionId, body, { origin })   → { key, url, … }       with the bodies exactly as it sends them
 *   jugnu.sink.upload(key, stream, { contentType, contentLength })  → Promise<{ bytes }>
 *   jugnu.sink.register(sessionId, body)              → { scoring: 'later' }
 *   jugnu.sink.status(sessionId)                      → { session, block, lastSeq, tasksDone, audio, audioWaiting }
 *   jugnu.sink.lastWordHint(sessionId, body)          → Promise<{ off: true } | { index } | { pending }>
 *   jugnu.results(sessionId)                          → what a results page needs
 *   jugnu.recordingFile(sessionId, taskId, itemId)    → the recording's file, or null
 *   jugnu.scoring.status()                            → { ready, missing: ['OPENROUTER_API_KEY' | 'ffmpeg'], model }
 *   jugnu.scoring.kick(sessionId) / .kickAll() / .sweep() / .idle() / .start() / .stop()
 *   jugnu.scoring.scoreFile({ file, taskId, form, grade, result })  → Promise<{ ok, marks } | { ok: false, reason }>
 *   jugnu.switches()                                  → the switches as they are now (lib/switches.js)
 *
 * Options: dataDir (default <repo>/jugnu/data), batteryDir or batteryDirs (searched in order; default
 * <repo>/jugnu/public/sa/batteries), env (default the process's), switches ({ name: value } overrides), log
 * ({ info, error }), now (a clock), maxAudioBytes, hintWords (a speech-to-text function for the last-word hint), and
 * scoring: stand-ins for what the marker reaches outside with (chatJSON, clipOf, sliceOf, pcmOf, speechOf, fetch,
 * model, limits, retryDelayMs, autoSweep).
 *
 * What a call answers. A call that worked answers its payload, as listed above. A call that was refused answers
 * { status: <the HTTP status to send>, error: <'invalid' | 'not_found' | 'not_ready' | 'error'>, reason? } and nothing
 * else: 400 with a reason for a bad body, 404 for a session or key that is not there, 500 for a failure inside. No call
 * throws for a bad request. So a route sends `out.status >= 400 ? out.status : 200` with the object as the body.
 *
 * Nothing is read, written, run or sent when this file is loaded or the library is made: folders appear with the
 * first session, ffmpeg is looked for when marking is first asked about, and the model is called only to mark.
 */

const path = require('path');
const fs = require('fs');
const createStore = require('./store');
const createBatteries = require('./batteries');
const createScorer = require('./score/sweep');
const createSink = require('./sink');
const createResults = require('./results');
const createLog = require('./log');
const switchesOf = require('./switches');

const REPO = path.resolve(__dirname, '..', '..');
const LANGS = ['ur', 'en'];

// what each refusal is sent as
const HTTP = { ok: 200, invalid: 400, not_found: 404, disabled: 404, not_ready: 409, error: 500 };

/** A handler's own answer → what the caller gets: the payload when it worked, else { status, error, reason? }. */
function answer(result) {
  const r = result || { status: 'error', reason: 'internal' };
  if (r.status === 'ok') {
    const { status: _ok, ...payload } = r; // eslint-disable-line no-unused-vars
    return payload;
  }
  const code = HTTP[r.status] || 500;
  return { status: code, error: HTTP[r.status] ? r.status : 'error', ...(r.reason ? { reason: r.reason } : {}) };
}

const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '');

function createJugnu(options = {}) {
  const env = options.env;
  const dataDir = path.resolve(options.dataDir || path.join(REPO, 'jugnu', 'data'));
  const batteryDirs = (Array.isArray(options.batteryDirs) && options.batteryDirs.length ? options.batteryDirs
    : [options.batteryDir || path.join(REPO, 'jugnu', 'public', 'sa', 'batteries')]).map((d) => path.resolve(d));
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const log = createLog({ env, log: options.log });
  const switches = () => switchesOf.read(env, options.switches);

  const store = createStore({ dataDir, now });
  const batteries = createBatteries({ dirs: batteryDirs });
  const { retryDelayMs, autoSweep, ...scoringDeps } = options.scoring || {};
  const scorer = createScorer({ store, batteries, env, switches, log, deps: scoringDeps, ...(retryDelayMs !== undefined ? { retryDelayMs } : {}), ...(autoSweep !== undefined ? { autoSweep } : {}) });
  const sink = createSink({ store, batteries, env, switches, scorer, log, now, ...(options.maxAudioBytes ? { maxAudioBytes: options.maxAudioBytes } : {}), hintWords: options.hintWords || null });
  const { results } = createResults({ store, batteries, switches, scorer });

  /** A session as it leaves the library: everything but the secret that guards its uploads. */
  function view(session) {
    if (!session) return null;
    const { upload_secret: _secret, ...rest } = session; // eslint-disable-line no-unused-vars
    return { ...rest, block: (session.device && session.device.block) || null };
  }

  const guarded = (name, fn) => (...args) => {
    try { return fn(...args); } catch (e) {
      log.error(`jugnu.${name}_failed`, { error: String((e && e.message) || e).slice(0, 200) });
      return answer({ status: 'error', reason: 'internal' });
    }
  };

  const sessions = {
    /** A new session under the id the child's page will use; the same id again answers the session already there. */
    create: guarded('session_create', (input) => {
      const o = input && typeof input === 'object' ? input : {};
      if (!store.validId(o.id)) return answer({ status: 'invalid', reason: 'bad_id' });
      if (typeof o.form !== 'string' || !createBatteries.FORM_RE.test(o.form)) return answer({ status: 'invalid', reason: 'bad_form' });
      const child = o.child && typeof o.child === 'object' ? o.child : {};
      const g = typeof child.grade === 'number' || (typeof child.grade === 'string' && child.grade.trim() !== '') ? Number(child.grade) : NaN;
      const grade = Number.isInteger(g) && g >= 0 && g <= 12 ? g : null;
      const lang = LANGS.includes(o.lang) ? o.lang : (/\.en$/.test(o.form) ? 'en' : 'ur');
      return view(store.createSession({
        id: o.id,
        child: { first_name: text(child.first_name, 60) || null, grade },
        form: o.form,
        lang,
        block: text(o.block, 40) || null,
        mode: text(o.mode, 40) || 'proctored',
      }));
    }),
    get: (id) => { try { return view(store.getSession(id)); } catch (_) { return null; } },
    list: () => { try { return store.listSessions().map(view); } catch (_) { return []; } },
    /** Removes the session and everything kept for it, recordings included. → whether there was one. */
    remove: (id) => { try { return store.removeSession(id); } catch (_) { return false; } },
  };

  /** The file of a recording that is on a task's row (itemId: one spoken answer of several); null when there is none. */
  function recordingFile(sessionId, taskId, itemId) {
    try {
      const row = store.getRow(sessionId, taskId);
      if (!row) return null;
      const key = itemId ? ((Array.isArray(row.audio_r2_keys) ? row.audio_r2_keys : []).find((k) => k && k.i === itemId) || {}).key : row.audio_r2_key;
      const file = key ? scorer.fileOf(key) : null;
      return file && fs.existsSync(file) ? file : null;
    } catch (_) {
      return null;
    }
  }

  return {
    dataDir,
    batteryDirs,
    sessions,
    sink: {
      batch: (sessionId, body) => answer(sink.saBatch(sessionId, body)),
      presign: (sessionId, body, extra) => answer(sink.saPresign(sessionId, body, extra)),
      upload: (key, stream, info) => sink.upload(key, stream, info).then(answer),
      register: (sessionId, body) => answer(sink.saRegister(sessionId, body)),
      status: (sessionId) => answer(sink.saStatus(sessionId)),
      lastWordHint: (sessionId, body) => sink.saLastWordHint(sessionId, body).then(answer),
    },
    results: guarded('results', (sessionId, opts) => answer(results(sessionId, opts))),
    recordingFile,
    scoring: {
      status: () => scorer.status(),
      kick: (sessionId) => scorer.kick(sessionId),
      /** Puts a session's "could not be marked" rows back to waiting and marks them now. → how many. */
      retry: (sessionId) => scorer.retry(sessionId),
      kickAll: () => scorer.kickAll(),
      /** One sweep of every session now (what the timer does); answers what it found and did. */
      sweep: () => scorer.sweepOnce(),
      idle: () => scorer.idle(),
      start: () => scorer.start(),
      stop: () => scorer.stop(),
      /** Marks one audio file as one task of a test file, outside any session (see jugnu/scripts/score-file.js). */
      scoreFile: (input) => scorer.scoreFile(input),
    },
    switches,
  };
}

module.exports = createJugnu;
module.exports.HTTP = HTTP;
module.exports.switches = switchesOf;
