'use strict';

/**
 * Jugnu's local web app (jugnu/app.js), over real HTTP on a free local port, with a stand-in library:
 * static files, the four calls the child's page makes, the upload, the coach's API, and the access code.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { createApp, findStatic, formFor, formsOf, csvCell, SINK } = require('../../jugnu/app');

const PUBLIC = path.join(__dirname, '..', '..', 'jugnu', 'public');

function fakeLib() {
  const sessions = new Map();
  const calls = [];
  const uploads = new Map();
  return {
    calls,
    uploads,
    sessions: {
      create: (s) => { const x = Object.assign({ created_at: '2031-01-05T09:00:00.000Z' }, s); sessions.set(s.id, x); return x; },
      get: (id) => sessions.get(id) || null,
      list: () => [...sessions.values()],
      remove: (id) => sessions.delete(id),
    },
    sink: {
      batch: (id, b) => { calls.push(['batch', id, b]); return { ackedTo: b.seqTo }; },
      presign: (id, b) => { calls.push(['presign', id, b]); return b.taskId === 'skip.me' ? { skip: true, reason: 'not_recorded' } : { key: `k-${b.taskId}`, url: `/jugnu/upload/k-${b.taskId}`, contentType: b.mime, expiresIn: 900, maxBytes: 1000 }; },
      upload: async (key, stream, o) => {
        if (!key.startsWith('k-')) return { status: 404, error: 'unknown_key' };
        const chunks = [];
        for await (const c of stream) chunks.push(c);
        uploads.set(key, { body: Buffer.concat(chunks), type: o.contentType });
        return { bytes: Buffer.concat(chunks).length };
      },
      register: (id, b) => { calls.push(['register', id, b]); return b.key === 'k-twice' ? { status: 400, reason: 'already_scored' } : { scoring: 'later' }; },
      status: (id) => ({ session: { id, status: 'in_progress' }, tasksDone: [], lastSeq: 3, audio: [] }),
      lastWordHint: () => ({ off: true }),
    },
    results: (id) => (sessions.has(id) ? {
      session: { id, status: 'completed' }, child: sessions.get(id).child, tasks: [
        { taskId: 'ma.add', title: { en: '=SUM(1,2)' }, recording: 'none', summary: { marked_by: 'phone', attempted: 3, correct: 2, per_minute: null, stopped: 'done' } },
      ], recordings: {}, scoring: { state: 'done', why: null },
    } : { status: 404, error: 'not_found' }),
    scoring: { status: () => ({ ready: false, missing: ['OPENROUTER_API_KEY'], model: null }), kick: (id) => calls.push(['kick', id]), retry: (id) => { calls.push(['retry', id]); return 2; }, idle: async () => {} },
    recordingFile: () => null,
  };
}

let server;
let base;
let lib;
let tmp;

function start(options) {
  lib = fakeLib();
  const app = createApp(Object.assign({ lib, publicDirs: [PUBLIC] }, options || {}));
  server = http.createServer(app.handle);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(app); }));
}

afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  server = null;
  if (tmp) { fs.rmSync(tmp, { recursive: true, force: true }); tmp = null; }
});

const json = (p, init) => fetch(base + p, init).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null), headers: r.headers }));
const post = (p, body) => json(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('static files', () => {
  test('the root goes to the coach page, and the coach page is served', async () => {
    await start();
    const r = await fetch(`${base}/`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/coach/');
    const page = await fetch(`${base}/coach/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(await page.text()).toMatch(/Start a test/);
  });

  test('the child page, its worker and Jugnu\'s picture are served with the right types', async () => {
    await start();
    const play = await fetch(`${base}/sa/play.html`);
    expect(play.status).toBe(200);
    expect(play.headers.get('cache-control')).toBe('no-cache');
    const sw = await fetch(`${base}/sa/sw.js`);
    expect(sw.headers.get('content-type')).toMatch(/javascript/);
    expect(sw.headers.get('service-worker-allowed')).toBe('/sa/');
    const pic = await fetch(`${base}/wq/jugnu_hello.webp`);
    expect(pic.headers.get('content-type')).toBe('image/webp');
  });

  test('a path can never leave the public folder', async () => {
    await start();
    for (const p of ['/sa/../app.js', '/sa/%2e%2e/%2e%2e/server.js', '/..%2fserver.js', '/coach/..%5c..%5cserver.js', '/sa/%00']) {
      const r = await fetch(base + p);
      expect([400, 404]).toContain(r.status);
    }
    expect(findStatic([PUBLIC], '/../server.js')).toBeNull();
    expect(findStatic([PUBLIC], '/sa/play.html')).not.toBeNull();
  });

  test('a range request gets just that part, which a phone needs to play audio', async () => {
    await start();
    const whole = await fetch(`${base}/wq/jugnu_hello.webp`);
    const size = Number(whole.headers.get('content-length'));
    const part = await fetch(`${base}/wq/jugnu_hello.webp`, { headers: { Range: 'bytes=0-9' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-9/${size}`);
    expect((await part.arrayBuffer()).byteLength).toBe(10);
    const bad = await fetch(`${base}/wq/jugnu_hello.webp`, { headers: { Range: `bytes=${size + 5}-` } });
    expect(bad.status).toBe(416);
  });

  test('a folder of your own tests is used before the starter test', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-app-'));
    fs.mkdirSync(path.join(tmp, 'sa', 'batteries'), { recursive: true });
    const mine = { grades: [1, 2], blocks: { B1: ['a.one'] }, block_names: { B1: { en: 'My part', ur: 'میرا حصہ' } }, tasks: [{ id: 'a.one' }] };
    fs.writeFileSync(path.join(tmp, 'sa', 'batteries', 'sa.coach.mine.en.json'), JSON.stringify(mine));
    fs.writeFileSync(path.join(tmp, 'sa', 'batteries', 'not-a-test.json'), '{}');
    const forms = formsOf([tmp]);
    expect(Object.keys(forms)).toEqual(['sa.coach.mine']);
    expect(forms['sa.coach.mine'].en).toMatchObject({ form: 'sa.coach.mine.en', grades: [1, 2], tasks: 1, blocks: [{ id: 'B1', name: { en: 'My part' }, tasks: 1 }] });
    expect(formFor(forms, 2, 'en').form).toBe('sa.coach.mine.en');
    expect(formFor(forms, 5, 'en').form).toBe('sa.coach.mine.en'); // no form lists grade 5: the first one there is
    expect(formFor(forms, 2, 'ur')).toBeNull();
  });
});

describe('the calls the child\'s page makes', () => {
  test('batch, presign, register and status reach the library with the page\'s own bodies', async () => {
    await start();
    lib.sessions.create({ id: 'sess-0001', child: { first_name: 'Ali', grade: 2 }, form: 'sa.coach.G3.A.en', lang: 'en' });
    const b = await post(`${SINK}sess-0001/batch`, { seqFrom: 1, seqTo: 4, events: [{ seq: 1 }], results: [] });
    expect(b).toMatchObject({ status: 200, body: { ackedTo: 4 } });
    const p = await post(`${SINK}sess-0001/presign`, { taskId: 'en.words', mime: 'audio/webm', bytes: 10 });
    expect(p.body).toMatchObject({ key: 'k-en.words', url: '/jugnu/upload/k-en.words' });
    const skip = await post(`${SINK}sess-0001/presign`, { taskId: 'skip.me', mime: 'audio/webm', bytes: 10 });
    expect(skip.body).toEqual({ skip: true, reason: 'not_recorded' });
    const up = await fetch(`${base}/jugnu/upload/k-en.words`, { method: 'PUT', headers: { 'Content-Type': 'audio/webm' }, body: Buffer.from('0123456789') });
    expect(up.status).toBe(200);
    expect(lib.uploads.get('k-en.words')).toMatchObject({ type: 'audio/webm' });
    expect(lib.uploads.get('k-en.words').body.toString()).toBe('0123456789');
    const reg = await post(`${SINK}sess-0001/register`, { taskId: 'en.words', key: 'k-en.words', bytes: 10, durationMs: 900 });
    expect(reg.body).toEqual({ scoring: 'later' });
    const st = await json(`${SINK}sess-0001/status`);
    expect(st.body).toMatchObject({ lastSeq: 3 });
    expect(lib.calls.map((c) => c[0])).toEqual(['batch', 'presign', 'presign', 'register']);
  });

  test('a refusal keeps the library\'s status and reason, which the page reads', async () => {
    await start();
    lib.sessions.create({ id: 'sess-0002', child: {}, form: 'f', lang: 'en' });
    const r = await post(`${SINK}sess-0002/register`, { taskId: 't', key: 'k-twice' });
    expect(r).toMatchObject({ status: 400, body: { reason: 'already_scored' } });
  });

  test('an unknown test, a bad id and a bad body are refused without reaching the library', async () => {
    await start();
    expect((await post(`${SINK}nobody-here/batch`, {})).status).toBe(404);
    expect((await post(`${SINK}x/batch`, {})).status).toBe(404);
    lib.sessions.create({ id: 'sess-0003', child: {}, form: 'f', lang: 'en' });
    const bad = await fetch(`${base}${SINK}sess-0003/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
    expect(bad.status).toBe(400);
    expect((await json(`${SINK}sess-0003/batch`)).status).toBe(405);
    expect(lib.calls).toEqual([]);
  });

  test('an upload with a key nobody was given is refused', async () => {
    await start();
    const r = await fetch(`${base}/jugnu/upload/guess`, { method: 'PUT', body: 'x' });
    expect(r.status).toBe(404);
    expect((await fetch(`${base}/jugnu/upload/k-x`, { method: 'POST', body: 'x' })).status).toBe(405);
  });
});

describe('the coach\'s API', () => {
  test('starting a test gives a link the child\'s page accepts', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-app-'));
    fs.mkdirSync(path.join(tmp, 'sa', 'batteries'), { recursive: true });
    const test1 = { grades: [1, 2, 3], blocks: { B2: ['en.words'] }, block_names: { B2: { en: 'English reading', ur: 'انگریزی پڑھنا' } }, tasks: [{ id: 'en.words' }] };
    fs.writeFileSync(path.join(tmp, 'sa', 'batteries', 'sa.coach.G3.A.en.json'), JSON.stringify(test1));
    await start({ publicDirs: [tmp, PUBLIC] });
    const r = await post('/jugnu/api/sessions', { first_name: '  Sara <b> ', grade: 2, lang: 'en', block: 'B2' });
    expect(r.status).toBe(201);
    const url = new URL(r.body.play_url, base);
    expect(url.pathname).toBe('/sa/play.html');
    // the same checks the child's page makes on its own address
    expect(url.searchParams.get('s')).toMatch(/^[A-Za-z0-9_-]{6,64}$/);
    expect(url.searchParams.get('form')).toMatch(/^sa\.(coach|game)\.[A-Za-z0-9]+(\.[A-Za-z0-9]+)?\.(en|ur)$/);
    expect(url.searchParams.get('mode')).toBe('proctored');
    expect(url.searchParams.get('block')).toBe('B2');
    expect(url.searchParams.get('back')).toMatch(/^\/(?!\/)[^\s\\]*$/);
    expect(url.hash).toBe('#n=Sara%20b');
    const s = lib.sessions.get(r.body.id);
    expect(s).toMatchObject({ child: { first_name: 'Sara b', grade: 2 }, form: 'sa.coach.G3.A.en', lang: 'en', block: 'B2', mode: 'proctored' });

    const odd = await post('/jugnu/api/sessions', { grade: 99, lang: 'xx', block: 'nope' });
    expect(lib.sessions.get(odd.body.id)).toMatchObject({ child: { first_name: null, grade: 3 }, lang: 'en', block: 'full' });
    expect(new URL(odd.body.play_url, base).hash).toBe('');
  });

  test('with no test file there is a plain hint instead of a broken test', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-app-'));
    await start({ publicDirs: [tmp] });
    const r = await post('/jugnu/api/sessions', { grade: 2, lang: 'en' });
    expect(r.status).toBe(409);
    expect(r.body.hint).toMatch(/build-test/);
  });

  test('state lists the tests so far, newest first, and says whether AI marking is on', async () => {
    const app = await start();
    lib.sessions.create({ id: 'sess-old1', child: { first_name: 'Ali', grade: 1 }, form: 'f', lang: 'en', created_at: '2031-01-01T00:00:00.000Z' });
    lib.sessions.create({ id: 'sess-new1', child: { first_name: 'Sara', grade: 2 }, form: 'f', lang: 'ur', created_at: '2031-02-01T00:00:00.000Z' });
    app.setPhoneLink('https://example.test/?k=abc');
    const r = await json('/jugnu/api/state');
    expect(r.body.sessions.map((s) => s.id)).toEqual(['sess-new1', 'sess-old1']);
    expect(r.body.scoring).toEqual({ ready: false, missing: ['OPENROUTER_API_KEY'], model: null, problem: null });
    expect(r.body.phone_link).toBe('https://example.test/?k=abc');
    expect(r.body.grades).toEqual([1, 2, 3, 4, 5]);
  });

  test('results, marking again and deleting a test', async () => {
    await start();
    lib.sessions.create({ id: 'sess-0009', child: { first_name: 'Ali', grade: 2 }, form: 'f', lang: 'en' });
    expect((await json('/jugnu/api/sessions/sess-0009/results')).body.tasks).toHaveLength(1);
    expect((await json('/jugnu/api/sessions/sess-0009/score', { method: 'POST' })).status).toBe(202);
    expect(lib.calls).toContainEqual(['retry', 'sess-0009']);
    expect((await json('/jugnu/api/sessions/sess-0009/audio/ma.add')).status).toBe(404);
    expect((await json('/jugnu/api/sessions/sess-0009', { method: 'DELETE' })).status).toBe(200);
    expect((await json('/jugnu/api/sessions/sess-0009/results')).status).toBe(404);
  });

  test('the spreadsheet export never lets a cell run as a formula', async () => {
    await start();
    lib.sessions.create({ id: 'sess-0010', child: { first_name: '=cmd()', grade: 2 }, form: 'f', lang: 'en', block: 'B5' });
    const r = await fetch(`${base}/jugnu/api/export.csv`);
    expect(r.headers.get('content-type')).toMatch(/text\/csv/);
    const rows = (await r.text()).trim().split('\n');
    expect(rows[0]).toBe('session,date,first_name,grade,part,task,title,marked_by,attempted,correct,per_minute,stopped,recording');
    expect(rows[1]).toBe('sess-0010,2031-01-05T09:00:00.000Z,\'=cmd(),2,B5,ma.add,"\'=SUM(1,2)",phone,3,2,,done,');
    expect(csvCell('a "b"')).toBe('"a ""b"""');
    expect(csvCell('-1+1')).toBe("'-1+1");
    expect(csvCell(null)).toBe('');
  });
});

describe('the access code, used when Jugnu is reachable from outside this computer', () => {
  test('without the code nothing is shown; the link sets it once', async () => {
    await start({ accessCode: 'open-sesame-123' });
    expect((await fetch(`${base}/coach/`)).status).toBe(403);
    expect((await fetch(`${base}/jugnu/api/state`)).status).toBe(403);
    expect((await fetch(`${base}/coach/?k=wrong`, { redirect: 'manual' })).status).toBe(403);
    const first = await fetch(`${base}/coach/?k=open-sesame-123&x=1`, { redirect: 'manual' });
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('/coach/?x=1'); // the code leaves the address bar
    const cookie = first.headers.get('set-cookie');
    expect(cookie).toMatch(/^jugnu_k=open-sesame-123; Path=\/; HttpOnly; SameSite=Lax/);
    const ok = await fetch(`${base}/jugnu/api/state`, { headers: { Cookie: cookie.split(';')[0] } });
    expect(ok.status).toBe(200);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  test('the cookie is marked secure only when the request came over https', async () => {
    await start({ accessCode: 'open-sesame-123', secureCookie: true });
    const plain = await fetch(`${base}/?k=open-sesame-123`, { redirect: 'manual' });
    expect(plain.headers.get('set-cookie')).not.toMatch(/Secure/);
    const viaHttps = await fetch(`${base}/?k=open-sesame-123`, { redirect: 'manual', headers: { 'X-Forwarded-Proto': 'https' } });
    expect(viaHttps.headers.get('set-cookie')).toMatch(/; Secure$/);
  });

  test('an upload is let through by its key alone, like a signed upload link', async () => {
    await start({ accessCode: 'open-sesame-123' });
    const r = await fetch(`${base}/jugnu/upload/k-task`, { method: 'PUT', headers: { 'Content-Type': 'audio/webm' }, body: 'abc' });
    expect(r.status).toBe(200);
    expect((await fetch(`${base}/jugnu/upload/guess`, { method: 'PUT', body: 'abc' })).status).toBe(404);
  });
});
