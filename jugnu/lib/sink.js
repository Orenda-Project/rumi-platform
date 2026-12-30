'use strict';

/**
 * The calls the child's page makes to save a test, answered from plain files:
 *
 *   saBatch         a batch of events and per-task results; the part and hand-over events become session timings;
 *                   idempotent; the end of the test completes the session
 *   saPresign       a place to upload one task's recording (or one spoken answer of it): a key and an address on this
 *                   server
 *   upload          the recording's bytes, allowed by the key alone
 *   saRegister      the recording arrived: put on the task's row and parked until it is marked
 *   saStatus        what the server holds for the session
 *   saLastWordHint  the story word where the child stopped, from the recording; needs a speech-to-text function, so
 *                   without one it answers "off"
 *
 * Each answers { status: 'ok', … } | { status: 'invalid', reason } | { status: 'not_found' } | { status: 'error',
 * reason: 'internal' } and never throws: a bad body is 'invalid' with a reason. lib/index.js turns that into what an
 * HTTP route sends.
 *
 * An upload key is jugnu/<session>/<secret>/<task>[__<item>].<ext>. The secret is 32 random hex characters made with
 * the session and kept on disk only, so a key cannot be guessed; the same task always gets the same key, so a retry
 * lands on the same file. A key works for one upload after each presign, and for 15 minutes.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { keepAudio, clipWaitMs } = require('./env');
const { tmpName, ensureDir } = require('./files');
const { ITEM_RE, TIMED, isInt, cleanEvent, keptEvent, keptEvents } = require('./events');
const { lastWordIndex } = require('./last-word-hint');

const MB = 1024 * 1024;
const MEDIA = {
  audio: {
    types: { 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3' },
    maxBytes: 25 * MB, // a 3-minute recording at 32 kb/s is under 1 MB
  },
};
const LANGS = ['ur', 'en'];
const TASK_RE = /^[a-z]{2}\.[a-z0-9_]{1,40}$/;
const MAX_EVENTS = 500;
const MAX_RESULTS = 40;
const PRESIGN_TTL_SECONDS = 15 * 60;
// jugnu / session / secret / file name. Each part has its own alphabet, so a key can never hold a path.
const KEY_RE = /^jugnu\/([A-Za-z0-9_-]{6,64})\/([a-f0-9]{32})\/([a-z]{2}\.[a-z0-9_]{1,40}(?:__[A-Za-z0-9_.-]{1,40})?\.(?:webm|ogg|m4a|mp3))$/;
const HINT_TIMEOUT_MS = 25 * 1000;

const baseType = (mime) => String(mime || '').split(';')[0].trim().toLowerCase();
const sameText = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function badRecording(taskId, itemId) {
  if (!TASK_RE.test(String(taskId || ''))) return 'bad_task';
  if (itemId !== undefined && itemId !== null && !ITEM_RE.test(String(itemId))) return 'bad_item';
  return null;
}

function createSink({ store, batteries, env, switches, scorer, log, now = () => new Date(), maxAudioBytes = MEDIA.audio.maxBytes, hintWords = null } = {}) {
  const audioKey = (session, taskId, itemId, ext) => `jugnu/${session.id}/${session.upload_secret}/${taskId}${itemId ? `__${itemId}` : ''}${ext}`;

  /** A handler on one session: the body's own fields, the session, and a catch so that nothing is ever thrown. */
  function onSession(name, fn) {
    return (sessionId, body, extra) => {
      try {
        const session = store.getSession(sessionId);
        if (!session) return { status: 'not_found' };
        return fn({ ...(body && typeof body === 'object' ? body : {}), sessionId: session.id }, session, extra || {});
      } catch (e) {
        log.error(`jugnu.${name}_failed`, { error: String((e && e.message) || e).slice(0, 200) });
        return { status: 'error', reason: 'internal' };
      }
    };
  }

  const whenOf = (e) => {
    const t = e.at ? Date.parse(e.at) : NaN;
    return Number.isFinite(t) ? new Date(t) : now();
  };

  const saBatch = onSession('batch', ({ sessionId, seqTo, events, results, lang, device }, session) => {
    if (!Array.isArray(events) || !Array.isArray(results) || events.length > MAX_EVENTS || results.length > MAX_RESULTS || !isInt(seqTo)) {
      return { status: 'invalid', reason: 'bad_batch' };
    }
    const clean = events.map(cleanEvent);
    const okResult = (r) => r && typeof r === 'object' && typeof r.task_id === 'string' && TASK_RE.test(r.task_id);
    if (clean.includes(null) || !results.every(okResult)) return { status: 'invalid', reason: 'bad_batch' };

    if (results.length) {
      const put = store.putResults(sessionId, results, LANGS.includes(lang) ? lang : null, { mcqFloor: switches().mcqFloor === true });
      if (!put || !put.ok) throw new Error(`results: ${(put && put.reason) || 'failed'}`);
    }
    for (const e of clean.filter((x) => TIMED.includes(x.type))) {
      const key = e.task_id && TASK_RE.test(e.task_id) ? `sa.${e.task_id}.${e.type}` : `sa.${e.type}`;
      store.recordTiming(sessionId, key, whenOf(e));
    }
    const start = clean.find((e) => e.type === 'session_start');
    const end = clean.find((e) => e.type === 'battery_end');
    const kept = keptEvents(events);
    const synced = store.markSynced(sessionId, {
      ...(kept.length ? { events: kept } : {}),
      lastSeq: seqTo,
      device: device && typeof device === 'object' ? device : null,
      clientStartedAt: start ? whenOf(start).toISOString() : null,
      clientFinishedAt: end ? whenOf(end).toISOString() : null,
    });
    if (!synced || !synced.ok) throw new Error(`sync: ${(synced && synced.reason) || 'failed'}`);
    // every event of the batch, in the session's append-only file (an event already there is not added again)
    store.appendEvents(sessionId, events.map(keptEvent));
    if (end && session.status !== 'completed') {
      store.setSessionStatus(sessionId, 'completed');
      store.recordTiming(sessionId, 'sa.finished', now());
    }
    // a row may have become ready to mark (questions tapped and parked for their story, or the test's end)
    if (results.length || end) scorer.kick(sessionId);
    return { status: 'ok', ackedTo: seqTo };
  });

  const saPresign = onSession('presign', ({ sessionId, taskId, itemId, mime, bytes }, session, { origin = '' }) => {
    const bad = badRecording(taskId, itemId);
    if (bad) return { status: 'invalid', reason: bad };
    const type = baseType(mime);
    const ext = MEDIA.audio.types[type];
    if (!ext) return { status: 'invalid', reason: 'wrong_type' };
    if (Number.isFinite(Number(bytes)) && Number(bytes) > maxAudioBytes) return { status: 'invalid', reason: 'too_large' };
    // a deployment that keeps no recordings: the page drops its copy and marks the task's audio as not kept
    if (!keepAudio(env)) return { status: 'ok', skip: true, reason: 'audio_off' };
    const key = audioKey(session, taskId, itemId, ext);
    const all = store.uploads(sessionId);
    all[key] = { task_id: taskId, item_id: itemId || null, content_type: type, expires_at: new Date(now().getTime() + PRESIGN_TTL_SECONDS * 1000).toISOString(), used_at: null };
    store.saveUploads(sessionId, all);
    const url = `${String(origin || '').replace(/\/+$/, '')}/jugnu/upload/${encodeURIComponent(key)}`;
    return { status: 'ok', key, url, contentType: type, expiresIn: PRESIGN_TTL_SECONDS, maxBytes: maxAudioBytes };
  });

  /**
   * The recording's bytes. The key alone allows it, like a signed upload link: it must have the shape of a key (which
   * leaves no room for a path), belong to a session that exists, carry that session's secret, have been given out by a
   * presign that is neither used nor past its time, and the bytes must be audio no larger than the limit. The file is
   * written under a temporary name and renamed into place once it is whole.
   */
  async function upload(key, stream, { contentType, contentLength } = {}) {
    let tmp = null;
    try {
      const m = typeof key === 'string' ? KEY_RE.exec(key) : null;
      if (!m) return { status: 'invalid', reason: 'bad_key' };
      const [, sessionId, secret, name] = m;
      const session = store.getSession(sessionId);
      if (!session || !sameText(secret, session.upload_secret)) return { status: 'not_found' };
      const all = store.uploads(sessionId);
      const minted = Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null;
      if (!minted || minted.used_at) return { status: 'not_found' };
      if (Date.parse(minted.expires_at) < now().getTime()) return { status: 'invalid', reason: 'expired' };
      if (contentType && !MEDIA.audio.types[baseType(contentType)]) return { status: 'invalid', reason: 'wrong_type' };
      if (contentLength != null && Number(contentLength) > maxAudioBytes) return { status: 'invalid', reason: 'too_large' };

      const file = store.audioFile(sessionId, name);
      ensureDir(path.dirname(file));
      tmp = tmpName(file);
      let bytes = 0;
      let tooLarge = false;
      let ended = false;
      const out = fs.createWriteStream(tmp);
      await new Promise((resolve, reject) => {
        out.on('error', reject);
        out.on('finish', resolve);
        stream.on('error', reject);
        stream.on('data', (chunk) => {
          if (tooLarge) return;   // past the limit: the rest is read and dropped
          bytes += chunk.length;
          if (bytes > maxAudioBytes) { tooLarge = true; out.end(); return; }
          if (!out.write(chunk)) { stream.pause(); out.once('drain', () => stream.resume()); }
        });
        stream.on('end', () => { ended = true; if (!tooLarge) out.end(); });
        // the sender went away before the end: nothing of a half recording is kept
        stream.on('close', () => { if (!ended && !tooLarge) reject(new Error('upload_cut_short')); });
      });
      if (tooLarge) { fs.rmSync(tmp, { force: true }); return { status: 'invalid', reason: 'too_large' }; }
      if (!bytes) { fs.rmSync(tmp, { force: true }); return { status: 'invalid', reason: 'empty' }; }
      // a recording whose task already has its marks is never replaced: the marks were made from the file that is there
      const row = store.getRow(sessionId, minted.task_id);
      const frozen = Boolean(row && row.ai_marks) && fs.existsSync(file);
      if (frozen) fs.rmSync(tmp, { force: true });
      else fs.renameSync(tmp, file);
      const after = store.uploads(sessionId);
      if (after[key]) { after[key].used_at = now().toISOString(); store.saveUploads(sessionId, after); }
      return { status: 'ok', bytes };
    } catch (e) {
      if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch (_) { /* nothing was written */ } }
      log.error('jugnu.upload_failed', { error: String((e && e.message) || e).slice(0, 200) });
      return { status: 'error', reason: 'internal' };
    }
  }

  /** Is the recording a key names on disk, with something in it? */
  function uploaded(key) {
    const file = scorer.fileOf(key);
    if (!file) return false;
    try { return fs.statSync(file).size > 0; } catch (_) { return false; }
  }

  const saRegister = onSession('register', ({ sessionId, taskId, itemId, key }, session) => {
    const bad = badRecording(taskId, itemId);
    if (bad) return { status: 'invalid', reason: bad };
    const minted = Object.values(MEDIA.audio.types).some((ext) => audioKey(session, taskId, itemId, ext) === key);
    if (!minted) return { status: 'invalid', reason: 'not_your_upload' };
    if (!uploaded(key)) return { status: 'invalid', reason: 'upload_missing' };
    const kept = store.setAudio(sessionId, taskId, itemId || null, key, { lateClips: clipWaitMs(env) != null });
    if (!kept || !kept.ok) {
      if (kept && kept.reason === 'frozen') return { status: 'invalid', reason: 'already_scored' };
      throw new Error((kept && kept.reason) || 'setAudio failed');
    }
    // the marker takes this session's parked recordings now (nothing happens when marking is off)
    scorer.kick(sessionId);
    return { status: 'ok', scoring: 'later' };
  });

  const saStatus = onSession('status', ({ sessionId }, session) => {
    const sum = store.summary(sessionId);
    if (!sum || !sum.ok) throw new Error((sum && sum.reason) || 'summary failed');
    return {
      status: 'ok',
      session: { id: session.id, status: session.status, grade: session.grade, form: session.form },
      block: sum.block,
      lastSeq: sum.lastSeq,
      tasksDone: sum.tasksDone,
      audio: sum.audio,
      audioWaiting: sum.audioWaiting || [],
    };
  });

  // ─── the last word read, from the recording ────────────────────────────────

  /** The story as the phone showed it: its words, and each version's (the phone's pick is not known yet). */
  function passageCandidates(session, taskId) {
    const lang = taskId.slice(0, 2) === 'en' ? 'en' : 'ur';
    const b = batteries.phoneBattery(session.grade, session.form, lang);
    const t = b && Array.isArray(b.tasks) ? b.tasks.find((x) => x && x.id === taskId) : null;
    if (!t || t.kind !== 'passage') return null;
    const words = (items) => (items || []).map((x) => String(x.target != null ? x.target : x.text || ''));
    return [{ id: null, tokens: words(t.items) }, ...(t.variants || []).map((v) => ({ id: v.id || null, tokens: words(v.items) }))]
      .filter((c) => c.tokens.length);
  }

  function bounded(ms, run) {
    const signal = AbortSignal.timeout(ms);
    return new Promise((resolve, reject) => {
      const fail = () => reject(new Error('hint_timeout'));
      signal.addEventListener('abort', fail, { once: true });
      Promise.resolve().then(() => run(signal)).then(resolve, reject).finally(() => signal.removeEventListener('abort', fail));
    });
  }

  /**
   * `hintWords(file, lang, signal)` → the words a speech-to-text engine heard in the recording, in order ([{ w }] or
   * plain strings). The library bundles none: without one, or with the `coachLastWord` switch off, the answer is
   * { off: true } and the page asks for a tap instead.
   */
  async function saLastWordHint(sessionId, body) {
    try {
      const session = store.getSession(sessionId);
      if (!session) return { status: 'not_found' };
      if (switches().coachLastWord !== true || typeof hintWords !== 'function') return { status: 'ok', off: true };
      const taskId = body && typeof body === 'object' ? body.taskId : null;
      if (!TASK_RE.test(String(taskId || ''))) return { status: 'invalid', reason: 'bad_task' };
      const cands = passageCandidates(session, String(taskId));
      if (!cands || !cands.length) return { status: 'invalid', reason: 'not_a_passage' };
      const row = store.getRow(session.id, taskId);
      if (!row || !row.audio_r2_key) return { status: 'ok', pending: true };
      const lang = taskId.slice(0, 2) === 'en' ? 'en' : 'ur';
      const t0 = Date.now();
      let heard;
      try {
        heard = await bounded(HINT_TIMEOUT_MS, (signal) => hintWords(scorer.fileOf(row.audio_r2_key), lang, signal));
      } catch (err) {
        log.info('jugnu.last_word_hint', { task: taskId, index: null, reason: 'stt_failed', ms: Date.now() - t0 });
        return { status: 'ok', index: null, reason: 'stt_failed' };
      }
      // the phone's rotation is not known here: the version the words heard fit best
      const best = cands.map((c) => ({ c, r: lastWordIndex(c.tokens, heard, lang) }))
        .reduce((a, b) => (b.r.matched > a.r.matched ? b : a));
      const out = { status: 'ok', index: best.r.index, heard: heard.length, matched: best.r.matched, variant: best.c.id };
      log.info('jugnu.last_word_hint', { task: taskId, index: out.index, heard: out.heard, matched: out.matched, ms: Date.now() - t0 });
      return out;
    } catch (e) {
      log.error('jugnu.last_word_hint_failed', { error: String((e && e.message) || e).slice(0, 200) });
      return { status: 'error', reason: 'internal' };
    }
  }

  return { saBatch, saPresign, upload, saRegister, saStatus, saLastWordHint };
}

module.exports = createSink;
Object.assign(module.exports, { MEDIA, PRESIGN_TTL_SECONDS, MAX_EVENTS, MAX_RESULTS, KEY_RE, badRecording });
