'use strict';

/**
 * Jugnu's local web app: one small HTTP handler with no dependencies.
 *
 * It serves three things:
 *   1. the child's page and its files (jugnu/public/sa, unchanged from the product), plus Jugnu's pictures and font;
 *   2. the four calls that page makes to save a test (batch, presign, register, status) and the upload itself,
 *      answered from plain files on this computer (jugnu/lib);
 *   3. the coach's pages (start a test, see results, listen to recordings) and their small JSON API.
 *
 * createApp(options) returns { handle(req, res), close() }. Nothing here listens on a port: server.js does that,
 * and the tests call handle() directly.
 *
 *   lib          the library from jugnu/lib (sessions, sink, results, scoring)
 *   publicDirs   folders searched in order for a static file; the first hit wins. A folder of your own tests and
 *                clips placed first overrides the starter test that ships in jugnu/public.
 *   accessCode   when set, every page needs this code once (as ?k=<code>), kept in a cookie. Used when the app is
 *                reachable from outside this computer, so that children's recordings stay private.
 *   log          function (line) for one line per request; default: quiet
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

// The child's page posts here. The path is fixed inside that page (sink-coach.js), so the local app answers on it.
const SINK = '/api/portal/leader/child-test/sa/session/';
const MAX_JSON = 4 * 1024 * 1024;
const SESSION_ID = /^[A-Za-z0-9_-]{6,64}$/;
const COOKIE = 'jugnu_k';

const GRADES = [1, 2, 3, 4, 5];
const LANGS = ['en', 'ur'];

function send(res, status, body, headers) {
  const h = Object.assign({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, headers || {});
  if (body == null) { res.writeHead(status, h); res.end(); return; }
  if (Buffer.isBuffer(body) || typeof body === 'string') {
    if (!h['Content-Type']) h['Content-Type'] = 'text/plain; charset=utf-8';
    res.writeHead(status, h); res.end(body); return;
  }
  h['Content-Type'] = 'application/json; charset=utf-8';
  res.writeHead(status, h); res.end(JSON.stringify(body));
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { req.pause(); reject(Object.assign(new Error('too_large'), { status: 413, close: true })); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { reject(Object.assign(new Error('bad_json'), { status: 400 })); return; }
      // the routes read fields of an object: anything else (null, a number, a list) is an empty one
      resolve(body && typeof body === 'object' && !Array.isArray(body) ? body : {});
    });
    req.on('error', reject);
  });
}

function cookieOf(req, name) {
  const raw = String(req.headers.cookie || '');
  const hit = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${name}=`));
  if (!hit) return null;
  try { return decodeURIComponent(hit.slice(name.length + 1)); } catch (_) { return null; }
}

function sameCode(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** A file inside one of the public folders, or null. Never follows a path out of its folder. */
function findStatic(dirs, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch (_) { return null; }
  if (rel.includes('\0')) return null;
  rel = path.posix.normalize(rel).replace(/^\/+/, '');
  if (!rel || rel.startsWith('..')) return null;
  for (const dir of dirs) {
    const file = path.join(dir, rel);
    if (file !== dir && !file.startsWith(dir + path.sep)) continue;
    let st = null;
    try { st = fs.statSync(file); } catch (_) { st = null; }
    if (st && st.isFile()) return { file, size: st.size, mtime: st.mtime };
  }
  return null;
}

/** Sends a file; answers Range requests, which a phone's audio player needs before it will play or seek. */
function sendFile(req, res, f, headers) {
  const type = TYPES[path.extname(f.file).toLowerCase()] || 'application/octet-stream';
  const h = Object.assign({
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Last-Modified': f.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    // The engine's files are read fresh each time; the service worker keeps its own copy for offline use.
    'Cache-Control': 'no-cache',
  }, headers || {});
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && f.size > 0) {
    let start = range[1] === '' ? null : Number(range[1]);
    let end = range[2] === '' ? null : Number(range[2]);
    if (start == null) { start = Math.max(0, f.size - (end || 0)); end = f.size - 1; }
    if (end == null || end >= f.size) end = f.size - 1;
    if (start > end || start >= f.size) { res.writeHead(416, { 'Content-Range': `bytes */${f.size}` }); res.end(); return; }
    h['Content-Range'] = `bytes ${start}-${end}/${f.size}`;
    h['Content-Length'] = end - start + 1;
    res.writeHead(206, h);
    if (req.method === 'HEAD') { res.end(); return; }
    pipeline(fs.createReadStream(f.file, { start, end }), res, () => {});
    return;
  }
  h['Content-Length'] = f.size;
  res.writeHead(200, h);
  if (req.method === 'HEAD') { res.end(); return; }
  pipeline(fs.createReadStream(f.file), res, () => {});
}

/** The tests on offer: one entry per language Jugnu can speak, with the parts a coach can pick. */
function formsOf(dirs) {
  const out = {};
  for (const dir of dirs) {
    const folder = path.join(dir, 'sa', 'batteries');
    let names = [];
    try { names = fs.readdirSync(folder); } catch (_) { names = []; }
    for (const name of names) {
      const m = /^(sa\.coach\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?)\.(en|ur)\.json$/.exec(name);
      if (!m || (out[m[1]] && out[m[1]][m[2]])) continue;
      let b = null;
      try { b = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')); } catch (_) { b = null; }
      if (!b || !Array.isArray(b.tasks)) continue;
      const blocks = Object.keys(b.blocks || {}).map((id) => ({
        id,
        name: (b.block_names && b.block_names[id]) || { en: id, ur: id },
        tasks: (b.blocks[id] || []).length,
      }));
      out[m[1]] = out[m[1]] || {};
      out[m[1]][m[2]] = { form: `${m[1]}.${m[2]}`, grades: Array.isArray(b.grades) ? b.grades : [], tasks: b.tasks.length, blocks };
    }
  }
  return out;
}

/** The form for a grade: the one that lists the grade, else the first one there is. */
function formFor(forms, grade, lang) {
  const ids = Object.keys(forms).filter((id) => forms[id][lang]).sort();
  const exact = ids.find((id) => forms[id][lang].grades.includes(grade));
  const id = exact || ids[0] || null;
  return id ? forms[id][lang] : null;
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  // A cell that starts with = + - @ is treated as a formula by spreadsheet programs: keep it as text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function createApp(options) {
  const o = options || {};
  const lib = o.lib;
  const publicDirs = (o.publicDirs || [path.join(__dirname, 'public')]).map((d) => path.resolve(d));
  const accessCode = o.accessCode || null;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const secureCookie = o.secureCookie === true;
  // The private https link a phone can open (set by server.js when it was started with --phone).
  let phoneLink = null;
  // Guessing the access code: after 30 wrong tries in a minute, no code is judged until the minute is over.
  const strikes = { n: 0, since: 0 };
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const tooManyGuesses = () => { if (now() - strikes.since > 60000) { strikes.n = 0; strikes.since = now(); } return strikes.n >= 30; };

  function allowed(req, url) {
    if (!accessCode) return true;
    if (url.pathname === '/healthz') return true;
    // An upload is allowed by its key alone, like a signed upload link: the key is long, random and used once.
    if (url.pathname.startsWith('/jugnu/upload/')) return true;
    const given = cookieOf(req, COOKIE);
    if (given == null || tooManyGuesses()) return false;
    if (sameCode(given, accessCode)) return true;
    strikes.n += 1;
    return false;
  }

  async function sink(req, res, url) {
    const rest = url.pathname.slice(SINK.length).split('/');
    let id = '';
    try { id = decodeURIComponent(rest[0] || ''); } catch (_) { id = ''; }
    const call = rest[1] || '';
    if (!SESSION_ID.test(id) || rest.length !== 2) return send(res, 404, { error: 'not_found' });
    if (!lib.sessions.get(id)) return send(res, 404, { error: 'no_session' });
    if (call === 'status' && req.method === 'GET') return send(res, 200, await lib.sink.status(id));
    if (req.method !== 'POST') return send(res, 405, { error: 'method' });
    const body = await readJson(req, MAX_JSON);
    let out;
    if (call === 'batch') out = await lib.sink.batch(id, body);
    else if (call === 'presign') out = await lib.sink.presign(id, body, { origin: '' });
    else if (call === 'register') out = await lib.sink.register(id, body);
    else if (call === 'last-word-hint') out = await lib.sink.lastWordHint(id, body);
    else return send(res, 404, { error: 'not_found' });
    // The library answers a refusal as { error | reason, status }; anything else is the page's answer.
    const status = out && Number.isInteger(out.status) && out.status >= 400 ? out.status : 200;
    if (status !== 200) { const b = Object.assign({}, out); delete b.status; return send(res, status, b); }
    return send(res, 200, out);
  }

  async function upload(req, res, url) {
    if (req.method !== 'PUT') return send(res, 405, { error: 'method' });
    let key;
    try { key = decodeURIComponent(url.pathname.slice('/jugnu/upload/'.length)); } catch (_) { return send(res, 400, { error: 'bad_key' }); }
    const length = Number(req.headers['content-length']);
    const out = await lib.sink.upload(key, req, {
      contentType: String(req.headers['content-type'] || ''),
      contentLength: Number.isFinite(length) ? length : null,
    });
    if (out && Number.isInteger(out.status) && out.status >= 400) { const b = Object.assign({}, out); delete b.status; return send(res, out.status, b); }
    return send(res, 200, { ok: true, bytes: out && out.bytes });
  }

  function state() {
    const forms = formsOf(publicDirs);
    const scoring = lib.scoring.status();
    const sessions = lib.sessions.list().map((s) => ({
      id: s.id, first_name: (s.child && s.child.first_name) || null, grade: (s.child && s.child.grade) || null,
      lang: s.lang, block: s.block || 'full', form: s.form, created_at: s.created_at, status: s.status || null,
    })).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return { forms, scoring: { ready: scoring.ready === true, missing: scoring.missing || [], model: scoring.model || null, problem: scoring.problem || null }, sessions, grades: GRADES, langs: LANGS, phone_link: phoneLink };
  }

  async function createSession(req, res) {
    const b = await readJson(req, 64 * 1024);
    const grade = GRADES.includes(Number(b.grade)) ? Number(b.grade) : 3;
    const lang = LANGS.includes(b.lang) ? b.lang : 'en';
    // Only a first name is kept, and only on this computer. An empty name is fine.
    const first = (typeof b.first_name === 'string' ? b.first_name : '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
    const f = formFor(formsOf(publicDirs), grade, lang);
    if (!f) return send(res, 409, { error: 'no_test', hint: 'No test file was found. Run: node jugnu/build-test.js' });
    const block = f.blocks.some((x) => x.id === b.block) ? b.block : 'full';
    const id = crypto.randomBytes(12).toString('base64url');
    const session = lib.sessions.create({ id, child: { first_name: first || null, grade }, form: f.form, lang, block, mode: 'proctored' });
    // a test that could not be written down must not be started: the child's answers would have nowhere to go
    if (!session || !session.id || !lib.sessions.get(id)) return send(res, 500, { error: 'not_saved', hint: 'Jugnu could not write to its data folder. Check that the folder exists and can be written to.' });
    const q = new URLSearchParams({ s: id, form: f.form, mode: 'proctored', lang, block, back: `/coach/results.html?s=${id}` });
    const play = `/sa/play.html?${q.toString()}${first ? `#n=${encodeURIComponent(first)}` : ''}`;
    return send(res, 201, { id: session.id || id, play_url: play, results_url: `/coach/results.html?s=${id}` });
  }

  async function sessionApi(req, res, url) {
    const rest = url.pathname.slice('/jugnu/api/sessions/'.length).split('/').map((s) => { try { return decodeURIComponent(s); } catch (_) { return ''; } });
    const id = rest[0];
    if (!SESSION_ID.test(id) || !lib.sessions.get(id)) return send(res, 404, { error: 'no_session' });
    if (rest.length === 1 && req.method === 'DELETE') {
      // only say it is gone when it is: a recording left on disk and no longer listed would be the worst outcome
      const gone = (await lib.sessions.remove(id)) === true;
      return send(res, gone ? 200 : 500, gone ? { ok: true } : { ok: false, error: 'not_deleted', hint: 'Some files could not be removed from the data folder.' });
    }
    if (rest[1] === 'results' && req.method === 'GET') {
      const r = await lib.results(id);
      if (r && Number.isInteger(r.status) && r.status >= 400) return send(res, r.status, { error: r.error || 'not_found' });
      // why the provider said no, when it did (a refused key, no credit): the page turns it into a sentence
      const problem = lib.scoring.status().problem || null;
      return send(res, 200, problem && r.scoring ? Object.assign({}, r, { scoring: Object.assign({}, r.scoring, { problem }) }) : r);
    }
    // "Mark the recordings now" / "Try marking again": rows that failed earlier get another go
    if (rest[1] === 'score' && req.method === 'POST') { const again = lib.scoring.retry ? lib.scoring.retry(id) : (lib.scoring.kick(id), 0); return send(res, 202, { ok: true, retried: again }); }
    if (rest[1] === 'audio' && (req.method === 'GET' || req.method === 'HEAD') && rest[2]) {
      const file = lib.recordingFile(id, rest[2], rest[3] || null);
      let st = null;
      try { st = file ? fs.statSync(file) : null; } catch (_) { st = null; }
      if (!st || !st.isFile()) return send(res, 404, { error: 'no_recording' });
      return sendFile(req, res, { file, size: st.size, mtime: st.mtime }, { 'Cache-Control': 'private, no-store' });
    }
    return send(res, 404, { error: 'not_found' });
  }

  async function exportCsv(res) {
    const head = ['session', 'date', 'first_name', 'grade', 'part', 'task', 'title', 'marked_by', 'attempted', 'correct', 'per_minute', 'stopped', 'recording'];
    const lines = [head.join(',')];
    for (const s of lib.sessions.list()) {
      let r = null;
      try { r = await lib.results(s.id); } catch (_) { r = null; }
      for (const t of (r && r.tasks) || []) {
        const m = t.summary || {};
        lines.push([
          s.id, s.created_at, s.child && s.child.first_name, s.child && s.child.grade, s.block || 'full', t.taskId || t.id,
          (t.title && t.title.en) || '', m.marked_by || '', m.attempted, m.correct, m.per_minute, m.stopped || '',
          t.recording && t.recording !== 'none' ? t.recording : '',
        ].map(csvCell).join(','));
      }
    }
    return send(res, 200, `${lines.join('\n')}\n`, { 'Content-Type': TYPES['.csv'], 'Content-Disposition': 'attachment; filename="jugnu-results.csv"' });
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (!accessCode) {
      // No access code means "this computer only". Another website open in the same browser must not be able to
      // start, read or delete tests, whether by posting across sites or by pointing its own name at this
      // computer, and a proxy in front of Jugnu must not expose it by accident.
      const host = String(req.headers.host || '').toLowerCase();
      const forwarded = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'cf-connecting-ip'].some((h) => req.headers[h]);
      if (forwarded || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return send(res, 403, 'Jugnu has no access code set, so it answers only on the computer it runs on.');
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: 'cross_site' });
    }
    // The access code arrives once in the link (?k=…), becomes a cookie, and leaves the address bar.
    if (accessCode && url.searchParams.has('k')) {
      if (tooManyGuesses()) return send(res, 429, 'Too many wrong codes. Wait a minute, then use the link shown where Jugnu was started.');
      if (!sameCode(url.searchParams.get('k'), accessCode)) { strikes.n += 1; return send(res, 403, 'This link has the wrong code. Use the link shown where Jugnu was started.'); }
      url.searchParams.delete('k');
      const q = url.searchParams.toString();
      return send(res, 302, null, {
        Location: url.pathname.replace(/^\/{2,}/, '/') + (q ? `?${q}` : ''),
        // "Secure" only when this request really came over https (a tunnel or a host in front says so), so the
        // same code still works on http://localhost
        'Set-Cookie': `${COOKIE}=${encodeURIComponent(accessCode)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${secureCookie && /\bhttps\b/.test(String(req.headers['x-forwarded-proto'] || '')) ? '; Secure' : ''}`,
      });
    }
    if (!allowed(req, url)) return send(res, 403, 'This page needs the link with the access code. It is shown where Jugnu was started.');

    const p = url.pathname;
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (p.startsWith(SINK)) return sink(req, res, url);
    if (p.startsWith('/jugnu/upload/')) return upload(req, res, url);
    if (p === '/jugnu/api/state' && req.method === 'GET') return send(res, 200, state());
    if (p === '/jugnu/api/sessions' && req.method === 'POST') return createSession(req, res);
    if (p.startsWith('/jugnu/api/sessions/')) return sessionApi(req, res, url);
    if (p === '/jugnu/api/export.csv' && req.method === 'GET') return exportCsv(res);
    if (p.startsWith('/jugnu/') || p.startsWith('/api/')) return send(res, 404, { error: 'not_found' });

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    if (p === '/') return send(res, 302, null, { Location: '/coach/' });
    // The child's page names no icon, so a browser asks for this one.
    if (p === '/favicon.ico') return send(res, 204, null, { 'Cache-Control': 'max-age=86400' });
    const f = findStatic(publicDirs, p.endsWith('/') ? `${p}index.html` : p);
    if (!f) return send(res, 404, 'Not found');
    const extra = {};
    // The offline worker may control the whole /sa/ folder.
    if (p === '/sa/sw.js') extra['Service-Worker-Allowed'] = '/sa/';
    return sendFile(req, res, f, extra);
  }

  function handle(req, res) {
    const started = Date.now();
    const shown = String(req.url).split('?')[0].replace(/^\/jugnu\/upload\/.*/, '/jugnu/upload/<key>');
    res.on('finish', () => log(`${req.method} ${shown} ${res.statusCode} ${Date.now() - started}ms`));
    route(req, res).catch((e) => {
      if (res.headersSent) { res.destroy(); return; }
      const status = e && Number.isInteger(e.status) ? e.status : 500;
      send(res, status, { error: status === 500 ? 'server_error' : (e.message || 'error') }, e && e.close ? { Connection: 'close' } : null);
      if (e && e.close) res.on('finish', () => req.destroy());
      if (status === 500) log(`error: ${e && e.stack ? e.stack : e}`);
    });
  }

  return { handle, state, setPhoneLink: (u) => { phoneLink = u || null; }, close: () => (lib.scoring.idle ? lib.scoring.idle() : Promise.resolve()) };
}

module.exports = { createApp, findStatic, formsOf, formFor, csvCell, SINK, COOKIE };
