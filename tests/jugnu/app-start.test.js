'use strict';

/** Starting Jugnu (jugnu/server.js): its options, the .env reader, and the QR code the coach page draws for a phone. */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { EventEmitter } = require('events');

const { parseArgs, loadEnvFile, isLoopback, startTunnel, DEFAULT_PORT } = require('../../jugnu/server');
const QR = require('../../jugnu/public/coach/qr');

describe('options', () => {
  test('defaults: this computer only, open the browser, no phone link', () => {
    expect(parseArgs([])).toMatchObject({ port: null, host: null, open: true, phone: false, help: false });
    expect(DEFAULT_PORT).toBe(4747);
  });

  test('each option in both spellings', () => {
    expect(parseArgs(['--port', '5000', '--host', '0.0.0.0', '--no-open', '--phone'])).toMatchObject({ port: 5000, host: '0.0.0.0', open: false, phone: true });
    expect(parseArgs(['--port=5001', '--data=/tmp/x', '--content', '/tmp/y'])).toMatchObject({ port: 5001, data: '/tmp/x', content: '/tmp/y' });
    expect(parseArgs(['-h']).help).toBe(true);
    expect(parseArgs(['--wat']).unknown).toBe('--wat');
  });

  test('only this computer counts as private', () => {
    expect(['127.0.0.1', 'localhost', '::1'].every(isLoopback)).toBe(true);
    expect(isLoopback('0.0.0.0')).toBe(false);
    expect(isLoopback('192.168.1.20')).toBe(false);
  });
});

describe('the .env reader', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-env-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('reads KEY=value lines and never replaces what is already set', () => {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, ['# a comment', 'ONE=1', 'export TWO="two words"', "THREE='3'", 'FOUR=4 # trailing note', 'EMPTY=', 'not a line', 'KEPT=from-file'].join('\n'));
    const env = { KEPT: 'already-set' };
    expect(loadEnvFile(file, env)).toBe(4);
    expect(env).toEqual({ KEPT: 'already-set', ONE: '1', TWO: 'two words', THREE: '3', FOUR: '4' });
  });

  test('a missing file is not an error', () => {
    expect(loadEnvFile(path.join(dir, 'nope.env'), {})).toBe(0);
  });
});

describe('the private link for a phone', () => {
  function fakeTool() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return { child, spawn: () => child };
  }
  const LINK = 'https://calm-green-sample-name.trycloudflare.com';

  test('the link is handed out only once the tunnel is connected and its name can be looked up', async () => {
    const tool = fakeTool();
    const asked = [];
    let answers = [false, false, true];
    const p = startTunnel(4747, null, { spawn: tool.spawn, everyMs: 5, nameExists: async (host) => { asked.push(host); return answers.shift(); } });
    tool.child.stderr.emit('data', `INF |  ${LINK}  |`);
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual([]); // not connected yet: asking now would teach the phone's network "no such site"
    tool.child.stderr.emit('data', 'INF Registered tunnel connection connIndex=0');
    const t = await p;
    expect(t).toMatchObject({ url: LINK, ready: true });
    expect(asked).toEqual(['calm-green-sample-name.trycloudflare.com', 'calm-green-sample-name.trycloudflare.com', 'calm-green-sample-name.trycloudflare.com']);
  });

  test('a link whose name never appears is still given, marked as not ready', async () => {
    const tool = fakeTool();
    const p = startTunnel(4747, null, { spawn: tool.spawn, everyMs: 5, waitMs: 30, nameExists: async () => false });
    tool.child.stderr.emit('data', `${LINK}\nRegistered tunnel connection`);
    expect(await p).toMatchObject({ url: LINK, ready: false });
  });

  test('a tool that stops, or never connects, gives no link', async () => {
    const a = fakeTool();
    const pa = startTunnel(4747, null, { spawn: a.spawn });
    a.child.emit('exit', 1);
    expect(await pa).toEqual({ url: null, why: 'failed' });
    const b = fakeTool();
    const pb = startTunnel(4747, null, { spawn: b.spawn, connectMs: 20 });
    b.child.stderr.emit('data', LINK); // a link was printed, but the tunnel never connected
    expect(await pb).toMatchObject({ url: null, why: 'timeout' });
  });
});

describe('the QR code for the phone link', () => {
  const finder = (m, r0, c0) => {
    for (let r = 0; r < 7; r += 1) for (let c = 0; c < 7; c += 1) {
      const dark = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      if (m[r0 + r][c0 + c] !== dark) return false;
    }
    return true;
  };

  test('picks the smallest size that holds the link and draws the three corner squares', () => {
    const link = 'https://quiet-river-sample-words.trycloudflare.com/?k=AbCdEf123456';
    const m = QR.matrix(link);
    const n = m.length;
    expect(n).toBe(17 + 4 * QR.versionFor(Buffer.byteLength(link)));
    expect(m.every((row) => row.length === n)).toBe(true);
    expect(finder(m, 0, 0) && finder(m, 0, n - 7) && finder(m, n - 7, 0)).toBe(true);
    // the timing lines alternate, and one cell is always dark
    for (let i = 8; i < n - 8; i += 1) { expect(m[6][i]).toBe(i % 2 === 0); expect(m[i][6]).toBe(i % 2 === 0); }
    expect(m[n - 8][8]).toBe(true);
  });

  test('the same text always gives the same code; a different text a different one', () => {
    expect(QR.matrix('http://localhost:4747/')).toEqual(QR.matrix('http://localhost:4747/'));
    expect(QR.matrix('http://localhost:4747/')).not.toEqual(QR.matrix('http://localhost:4748/'));
  });

  test('sizes grow with the text, and a text that cannot fit is refused in words', () => {
    expect(QR.versionFor(10)).toBe(1);
    expect(QR.versionFor(60)).toBe(4);
    expect(QR.versionFor(213)).toBe(10);
    expect(QR.versionFor(214)).toBe(0);
    expect(() => QR.matrix('x'.repeat(400))).toThrow(/too long/);
  });

  test('the picture is a plain svg with a quiet border, in the page\'s navy', () => {
    const svg = QR.svg('http://localhost:4747/', 200);
    const n = QR.matrix('http://localhost:4747/').length;
    expect(svg).toMatch(new RegExp(`viewBox="0 0 ${n + 8} ${n + 8}"`));
    expect(svg).toMatch(/fill="#001F3F"/);
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });
});
