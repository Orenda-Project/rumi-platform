'use strict';

/**
 * Jugnu keeps children's answers and voice recordings, so these are the ways it must not be reachable or broken:
 * by another website open in the same browser, by a proxy put in front of it, by guessing the access code, by a
 * phone (or a program pretending to be one) that sends too much, and by its own files being readable by others.
 * Each test here is an attack that worked before its fix.
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');

const { createApp, SINK } = require('../../jugnu/app');
const { main, MIN_CODE } = require('../../jugnu/server');
const kit = require('./fixtures/kit');

const PUBLIC = path.join(__dirname, '..', '..', 'jugnu', 'public');

let server;
let base;
let port;

function start(options) {
  const made = kit.make();
  const app = createApp(Object.assign({ lib: made.jugnu, publicDirs: [made.batteryDirAsPublic || PUBLIC] }, options || {}));
  server = http.createServer(app.handle);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    resolve(Object.assign({ app }, made));
  }));
}

afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  server = null;
});
afterAll(kit.cleanup);

/** One raw request, so the Host and Origin headers can be anything. */
function raw(method, pathname, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

describe('with no access code, Jugnu answers only its own pages on this computer', () => {
  test('a page on another site cannot start a test, by any content type', async () => {
    const { jugnu } = await start();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/json']) {
      const r = await raw('POST', '/jugnu/api/sessions', { Host: `127.0.0.1:${port}`, Origin: 'https://another-site.example', 'Content-Type': type }, '{"first_name":"made elsewhere","grade":5}');
      expect(r.status).toBe(403);
    }
    expect((await raw('POST', '/jugnu/api/sessions', { Host: `127.0.0.1:${port}`, Origin: 'null', 'Content-Type': 'text/plain' }, '{}')).status).toBe(403);
    expect(jugnu.sessions.list()).toEqual([]);
  });

  test('a host name pointed at this computer is refused, so its page cannot read or delete anything', async () => {
    const { jugnu } = await start();
    const s = kit.session(jugnu);
    for (const host of ['attacker.example', `attacker.example:${port}`, '127.0.0.1.attacker.example', 'localhost.attacker.example', '127.0.0.1@attacker.example']) {
      expect((await raw('GET', '/jugnu/api/state', { Host: host })).status).toBe(403);
      expect((await raw('GET', '/jugnu/api/export.csv', { Host: host })).status).toBe(403);
      expect((await raw('DELETE', `/jugnu/api/sessions/${s.id}`, { Host: host })).status).toBe(403);
      expect((await raw('GET', '/coach/', { Host: host })).status).toBe(403);
    }
    expect(jugnu.sessions.get(s.id)).not.toBeNull();
  });

  test('a request that came through a proxy is refused: a proxy in front must not expose it by accident', async () => {
    await start();
    for (const h of [{ 'X-Forwarded-For': '203.0.113.9' }, { 'X-Forwarded-Host': 'jugnu.school.example' }, { Forwarded: 'for=203.0.113.9' }, { 'X-Real-IP': '203.0.113.9' }, { 'CF-Connecting-IP': '203.0.113.9' }]) {
      const r = await raw('GET', '/jugnu/api/state', Object.assign({ Host: `127.0.0.1:${port}` }, h));
      expect(r.status).toBe(403);
      expect(r.text).toMatch(/no access code/);
    }
  });

  test('the coach\'s own page and the child\'s own page still work, by either local name', async () => {
    await start({ publicDirs: [PUBLIC] });
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      expect((await raw('GET', '/coach/', { Host: host })).status).toBe(200);
      const made = await raw('POST', '/jugnu/api/sessions', { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json' }, '{"grade":2,"lang":"en"}');
      expect(made.status).toBe(201);
      const id = JSON.parse(made.text).id;
      const b = await raw('POST', `${SINK}${id}/batch`, { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json' }, JSON.stringify(kit.batch()));
      expect(b.status).toBe(200);
    }
  });
});

describe('the access code', () => {
  test('a code in the settings, or a public address, turns the code on even when Jugnu listens only on this computer', async () => {
    const quiet = process.stdout.write;
    process.stdout.write = () => true;
    try {
      for (const env of [{ JUGNU_ACCESS_CODE: 'a-long-code-only-your-team-knows' }, { JUGNU_PUBLIC_URL: 'https://jugnu.school.example' }]) {
        const dataDir = kit.tmpDir('jugnu-start-');
        const started = await main(['--no-open', '--port', '0', '--data', dataDir], Object.assign({ PATH: process.env.PATH, JUGNU_SCORING: 'off' }, env));
        expect(started.host).toBe('127.0.0.1');
        expect(typeof started.accessCode).toBe('string');
        expect(started.accessCode.length).toBeGreaterThanOrEqual(MIN_CODE);
        const p = started.server.address().port;
        const r = await fetch(`http://127.0.0.1:${p}/jugnu/api/state`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
        expect(r.status).toBe(403);
        started.lib.scoring.stop();
        started.server.closeAllConnections();
        await new Promise((res) => started.server.close(res));
      }
    } finally { process.stdout.write = quiet; }
  });

  test('a code too short to keep anyone out is refused at the start, in words', async () => {
    const said = [];
    const quiet = process.stderr.write;
    process.stderr.write = (t) => { said.push(String(t)); return true; };
    const before = process.exitCode;
    try {
      const started = await main(['--no-open', '--port', '0', '--data', kit.tmpDir('jugnu-start-')], { PATH: process.env.PATH, JUGNU_ACCESS_CODE: 'abc123' });
      expect(started).toBeNull();
      expect(said.join('')).toMatch(/JUGNU_ACCESS_CODE must be at least 12 characters/);
    } finally { process.stderr.write = quiet; process.exitCode = before; }
  });

  test('guessing is cut off: after 30 wrong codes in a minute even the right one waits', async () => {
    let clock = 1000000;
    await start({ accessCode: 'open-sesame-123', now: () => clock });
    for (let i = 0; i < 30; i += 1) expect((await fetch(`${base}/coach/?k=wrong-${i}`, { redirect: 'manual' })).status).toBe(403);
    expect((await fetch(`${base}/coach/?k=wrong-again`, { redirect: 'manual' })).status).toBe(429);
    expect((await fetch(`${base}/coach/?k=open-sesame-123`, { redirect: 'manual' })).status).toBe(429);
    expect((await fetch(`${base}/jugnu/api/state`, { headers: { Cookie: 'jugnu_k=open-sesame-123' } })).status).toBe(403);
    clock += 61000;
    expect((await fetch(`${base}/coach/?k=open-sesame-123`, { redirect: 'manual' })).status).toBe(302);
    // wrong cookies count as guesses too
    for (let i = 0; i < 30; i += 1) await fetch(`${base}/jugnu/api/state`, { headers: { Cookie: `jugnu_k=guess-${i}` } });
    expect((await fetch(`${base}/coach/?k=open-sesame-123`, { redirect: 'manual' })).status).toBe(429);
  });

  test('after the right code the redirect stays on this site', async () => {
    await start({ accessCode: 'open-sesame-123' });
    const r = await raw('GET', '/.//another-site.example/?k=open-sesame-123', { Host: `127.0.0.1:${port}` });
    expect(r.status).toBe(302);
    expect(r.headers.location.startsWith('//')).toBe(false);
  });

  test('a cookie that is not text is simply not the code', async () => {
    await start({ accessCode: 'open-sesame-123' });
    expect((await fetch(`${base}/jugnu/api/state`, { headers: { Cookie: 'jugnu_k=%E0%A4%A' } })).status).toBe(403);
  });
});

describe('what a phone may store', () => {
  test('a deeply nested result does not blow up on disk: files are written on one line', async () => {
    const { jugnu, dataDir } = await start();
    const s = kit.session(jugnu);
    let nested = 'x';
    for (let i = 0; i < 400; i += 1) nested = [nested];
    const out = jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2', { extra: nested })] }));
    expect(out).toMatchObject({ ackedTo: 0 });
    const file = kit.rowFile(dataDir, s.id, 'ma.discrimination2');
    const text = fs.readFileSync(file, 'utf8');
    expect(text.trim().split('\n')).toHaveLength(1);
    expect(text.length).toBeLessThan(8000);
  });

  test('one result has a size limit; a big event is taken, and little of it is kept', async () => {
    const { jugnu, dataDir } = await start();
    const s = kit.session(jugnu);
    const big = 'y'.repeat(300 * 1024);
    expect(jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2', { note: big })] }))).toMatchObject({ status: 400, reason: 'bad_batch' });
    // a big event is the page's normal behaviour (a finished task lists every item): the batch is taken, and what is
    // kept of the event is small. Refusing it would stop the phone's whole upload, which a real test once hit.
    expect(jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(1, 'task_end', { value: { cells: big.slice(0, 20000) } }), kit.ev(2, 'z'.repeat(5000))], results: [kit.tapped('ma.discrimination2')] }))).toMatchObject({ ackedTo: 2 });
    const kept = fs.readFileSync(path.join(dataDir, 'sessions', s.id, 'events.jsonl'), 'utf8');
    expect(kept.length).toBeLessThan(1000);
    expect(kept).not.toContain('z'.repeat(41));
  });

  test('a session cannot open more rows, timings or upload keys than any real test needs', async () => {
    const { jugnu, dataDir } = await start();
    const s = kit.session(jugnu);
    const many = (from, n) => Array.from({ length: n }, (_, i) => kit.tapped(`zz.task${from + i}`));
    for (let i = 0; i < 5; i += 1) expect(jugnu.sink.batch(s.id, kit.batch({ results: many(i * 40, 40) }))).toMatchObject({ ackedTo: 0 });
    expect(jugnu.sink.batch(s.id, kit.batch({ results: many(200, 1) }))).toMatchObject({ status: 400, reason: 'bad_batch' });
    expect(fs.readdirSync(path.join(dataDir, 'sessions', s.id, 'rows'))).toHaveLength(200);
    // a result for a row that already exists is still taken
    expect(jugnu.sink.batch(s.id, kit.batch({ results: many(0, 1) }))).toMatchObject({ ackedTo: 0 });

    const t = kit.session(jugnu);
    for (let b = 0; b < 3; b += 1) {
      jugnu.sink.batch(t.id, kit.batch({ events: Array.from({ length: 400 }, (_, i) => kit.ev(b * 400 + i, 'task_start', { task_id: `zz.t${b * 400 + i}` })) }));
    }
    expect(Object.keys(kit.readJson(path.join(dataDir, 'sessions', t.id, 'session.json')).timings).length).toBeLessThanOrEqual(600);

    const u = kit.session(jugnu);
    let refused = null;
    for (let i = 0; i < 401 && !refused; i += 1) {
      const pre = jugnu.sink.presign(u.id, { taskId: 'en.words4', itemId: `q${i}`, mime: 'audio/webm', bytes: 10 }, { origin: '' });
      if (!pre.key) refused = pre;
    }
    expect(refused).toMatchObject({ status: 400, reason: 'too_many' });
  });

  test('an upload key works for one upload, even when two arrive together', async () => {
    const { jugnu } = await start();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4')] }));
    const pre = jugnu.sink.presign(s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 4000 }, { origin: '' });
    const slow = (size) => Readable.from((async function* gen() { yield Buffer.alloc(size / 2, 1); await new Promise((r) => setTimeout(r, 30)); yield Buffer.alloc(size / 2, 1); }()));
    const both = await Promise.all([
      jugnu.sink.upload(pre.key, slow(4000), { contentType: 'audio/webm', contentLength: 4000 }),
      jugnu.sink.upload(pre.key, slow(2000), { contentType: 'audio/webm', contentLength: 2000 }),
    ]);
    expect(both.filter((r) => r.bytes).length).toBe(1);
    expect(both.filter((r) => r.status === 404).length).toBe(1);
    // an upload that fails gives the key back, so the phone's retry works
    const again = jugnu.sink.presign(s.id, { taskId: 'en.story_w3', mime: 'audio/webm', bytes: 10 }, { origin: '' });
    expect(await jugnu.sink.upload(again.key, kit.stream(Buffer.alloc(0)), { contentType: 'audio/webm', contentLength: 0 })).toMatchObject({ status: 400, reason: 'empty' });
    expect(await jugnu.sink.upload(again.key, kit.stream(kit.bytes(64)), { contentType: 'audio/webm', contentLength: 64 })).toMatchObject({ bytes: 64 });
  });
});

describe('the files on disk', () => {
  const posix = process.platform !== 'win32';

  (posix ? test : test.skip)('answers and recordings can be read only by the account that runs Jugnu', async () => {
    const { jugnu, dataDir } = await start();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(1, 'session_start')], results: [kit.spoken('en.words4')] }));
    await kit.sendRecording(jugnu, s.id, 'en.words4');
    const dir = path.join(dataDir, 'sessions', s.id);
    const mode = (f) => (fs.statSync(f).mode & 0o777).toString(8);
    expect(mode(dir)).toBe('700');
    expect(mode(path.join(dir, 'audio'))).toBe('700');
    for (const f of ['session.json', 'events.jsonl', 'uploads.json', path.join('rows', 'en.words4.json'), path.join('audio', 'en.words4.webm')]) expect([f, mode(path.join(dir, f))]).toEqual([f, '600']);
  });

  test('deleting a test says so only when its files are really gone', async () => {
    const { jugnu, dataDir } = await start();
    const s = kit.session(jugnu);
    expect((await fetch(`${base}/jugnu/api/sessions/${s.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(fs.existsSync(path.join(dataDir, 'sessions', s.id))).toBe(false);
    expect((await fetch(`${base}/jugnu/api/sessions/${s.id}`, { method: 'DELETE' })).status).toBe(404);
    expect(jugnu.sessions.remove('no-such-session')).toBe(false);
  });

  (posix && process.getuid && process.getuid() !== 0 ? test : test.skip)('a test that cannot be written down is not started', async () => {
    const { dataDir } = await start({ publicDirs: [PUBLIC] });
    const sessions = path.join(dataDir, 'sessions');
    fs.mkdirSync(sessions, { recursive: true });
    fs.chmodSync(sessions, 0o500);
    try {
      const r = await fetch(`${base}/jugnu/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"grade":2,"lang":"en"}' });
      expect(r.status).toBe(500);
      expect((await r.json()).error).toBe('not_saved');
    } finally { fs.chmodSync(sessions, 0o700); }
  });
});

describe('requests that used to stop or confuse the server', () => {
  test('a recording deleted while it is being sent does not stop the server', async () => {
    const { jugnu } = await start();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4')] }));
    await kit.sendRecording(jugnu, s.id, 'en.words4', { body: kit.bytes(64 * 1024) });
    await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        const host = `Host: 127.0.0.1:${port}\r\n`;
        sock.write(`GET /jugnu/api/sessions/${s.id}/audio/en.words4 HTTP/1.1\r\n${host}\r\nDELETE /jugnu/api/sessions/${s.id} HTTP/1.1\r\n${host}Connection: close\r\n\r\n`);
      });
      sock.on('data', () => {});
      sock.on('close', resolve);
      sock.on('error', resolve);
      setTimeout(() => { sock.destroy(); resolve(); }, 1500);
    });
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  test('odd bodies get a plain answer, never a server error', async () => {
    await start({ publicDirs: [PUBLIC] });
    const post = (body) => fetch(`${base}/jugnu/api/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect((await post('null')).status).toBe(201);
    expect((await post('[1,2,3]')).status).toBe(201);
    expect((await post('{"first_name":{"toString":"x"},"grade":"two"}')).status).toBe(201);
    expect((await post('{not json')).status).toBe(400);
    const tooBig = await post(JSON.stringify({ first_name: 'x'.repeat(70 * 1024) }));
    expect(tooBig.status).toBe(413);
    expect((await fetch(`${base}${SINK}%E0%A4%A/batch`, { method: 'POST', body: '{}' })).status).toBe(404);
  });

  test('the request log never holds an upload\'s key', async () => {
    const lines = [];
    const { jugnu } = await start({ log: (l) => lines.push(l) });
    const s = kit.session(jugnu);
    const pre = jugnu.sink.presign(s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 }, { origin: '' });
    const secret = pre.key.split('/')[2];
    await fetch(`${base}/jugnu/upload/${encodeURIComponent(pre.key)}`, { method: 'PUT', headers: { 'Content-Type': 'audio/webm' }, body: Buffer.alloc(10, 1) });
    expect(lines.some((l) => /PUT \/jugnu\/upload\/<key> 200/.test(l))).toBe(true);
    expect(lines.join('\n')).not.toContain(secret);
  });
});

describe('the audio converter', () => {
  const media = require('../../jugnu/lib/scoring/media')({ env: { PATH: process.env.PATH } });
  const has = media.available();

  (has ? test : test.skip)('a file that is not audio leaves nothing behind in the temp folder', async () => {
    const dir = kit.tmpDir('jugnu-media-');
    const file = path.join(dir, 'not-audio.webm');
    fs.writeFileSync(file, 'this is not a recording');
    const before = fs.readdirSync(os.tmpdir()).filter((n) => /^jugnu-/.test(n)).flatMap((n) => { try { return fs.readdirSync(path.join(os.tmpdir(), n)).filter((x) => /^clip-/.test(x)); } catch (_) { return []; } }).length;
    await expect(media.cutClip(file, 0, 5, 'mp3')).rejects.toBeTruthy();
    const after = fs.readdirSync(os.tmpdir()).filter((n) => /^jugnu-/.test(n)).flatMap((n) => { try { return fs.readdirSync(path.join(os.tmpdir(), n)).filter((x) => /^clip-/.test(x)); } catch (_) { return []; } }).length;
    expect(after).toBe(before);
  });

  (has ? test : test.skip)('a recording that claims to be hours long is cut to a quarter of an hour at most, and can be stopped', async () => {
    const dir = kit.tmpDir('jugnu-media-');
    const file = path.join(dir, 'long.wav');
    // a WAV header that says: one sample a second, 7,200 samples (two hours of silence in 7 KB)
    const n = 7200;
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(1, 24); h.writeUInt32LE(1, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.write('data', 36); h.writeUInt32LE(n, 40);
    fs.writeFileSync(file, Buffer.concat([h, Buffer.alloc(n, 128)]));
    const clip = await media.cutClip(file, 0, n, 'mp3');
    const seconds = Buffer.from(clip.base64, 'base64').length / 6000; // 48 kb/s is 6,000 bytes a second
    media.cleanup(clip.path);
    expect(seconds).toBeLessThan(16 * 60);
    const stop = new AbortController();
    const cut = media.cutClip(file, 0, n, 'mp3', stop.signal);
    stop.abort();
    await expect(cut).rejects.toBeTruthy();
  }, 60000);
});
