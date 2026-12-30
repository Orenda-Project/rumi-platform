#!/usr/bin/env node
'use strict';

/**
 * Starts Jugnu on this computer.
 *
 *   node jugnu/server.js                 open http://localhost:4747 and start a test
 *   node jugnu/server.js --phone         also open a private https link, so a phone can run the test
 *   node jugnu/server.js --port 5000     another port
 *   node jugnu/server.js --no-open       do not open the browser
 *
 * No accounts and no install step: it needs only Node 22 or newer. Tests and recordings are kept as files in
 * jugnu/data on this computer. AI marking of the read-aloud tasks is optional: see jugnu/README.md.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEFAULT_PORT = 4747;
// The shortest access code a person may choose. The one Jugnu makes itself is 12 random characters (72 bits).
const MIN_CODE = 12;

/** Reads KEY=value lines from a file into the environment, without replacing anything already set. */
function loadEnvFile(file, env) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return 0; }
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    if (v === '' || env[m[1]] != null) continue;
    env[m[1]] = v;
    n += 1;
  }
  return n;
}

function parseArgs(argv) {
  const a = { port: null, host: null, open: true, phone: false, data: null, content: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    const next = () => { i += 1; return argv[i]; };
    if (x === '--help' || x === '-h') a.help = true;
    else if (x === '--no-open') a.open = false;
    else if (x === '--phone' || x === '--tunnel') a.phone = true;
    else if (x === '--port' || x === '-p') a.port = Number(next());
    else if (x.startsWith('--port=')) a.port = Number(x.slice(7));
    else if (x === '--host') a.host = next();
    else if (x.startsWith('--host=')) a.host = x.slice(7);
    else if (x === '--data') a.data = next();
    else if (x.startsWith('--data=')) a.data = x.slice(7);
    else if (x === '--content') a.content = next();
    else if (x.startsWith('--content=')) a.content = x.slice(10);
    else a.unknown = x;
  }
  return a;
}

const HELP = `Jugnu: a reading and maths test a child takes on a phone.

  node jugnu/server.js [options]

  --phone          open a private https link so a phone can run the test (needs cloudflared)
  --port <n>       port on this computer (default ${DEFAULT_PORT}, or JUGNU_PORT)
  --host <addr>    address to listen on (default 127.0.0.1: this computer only)
  --data <dir>     where tests and recordings are kept (default jugnu/data, or JUGNU_DATA_DIR)
  --content <dir>  a folder of your own tests and clips, used before the starter test (or JUGNU_CONTENT_DIR)
  --no-open        do not open the browser
`;

function isLoopback(host) { return host === '127.0.0.1' || host === 'localhost' || host === '::1'; }

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  try { const c = spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); } catch (_) { /* no browser to open */ }
}

/** Asks a public name service (over https, so no local cache is touched) whether a host name exists yet. */
function nameExists(host) {
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`;
  return fetch(url, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => !!(j && j.Status === 0 && Array.isArray(j.Answer) && j.Answer.length), () => false);
}

/**
 * Starts a free Cloudflare quick tunnel to this port. Resolves with { url, ready } once the tunnel is connected:
 * ready is true when the link's name can be looked up, false when it still could not be after waitMs. The link is
 * never handed out before the tunnel is connected: a phone that asks too early is told "no such site" and keeps
 * that answer for a minute.
 */
function startTunnel(port, onExit, opts) {
  const o = opts || {};
  const waitMs = o.waitMs == null ? 45000 : o.waitMs;
  const exists = o.nameExists || nameExists;
  const run = o.spawn || spawn;
  return new Promise((resolve) => {
    if (!o.spawn) {
      const has = spawnSync('cloudflared', ['--version'], { stdio: 'ignore' });
      if (has.error || has.status !== 0) { resolve({ url: null, why: 'missing' }); return; }
    }
    const child = run('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let done = false;
    let url = null;
    let connected = false;
    let giveUp = null;
    const finish = (v) => { if (!done) { done = true; clearTimeout(giveUp); resolve(v); } };
    const check = async () => {
      const host = new URL(url).host;
      const until = Date.now() + waitMs;
      for (;;) {
        if (await exists(host)) { finish({ url, ready: true, child }); return; }
        if (done || Date.now() >= until) { finish({ url, ready: false, child }); return; }
        await new Promise((r) => setTimeout(r, o.everyMs || 4000));
      }
    };
    const seen = (buf) => {
      const text = String(buf);
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text);
      if (m && !url) url = m[0];
      if (/Registered tunnel connection/.test(text)) connected = true;
      if (url && connected && !seen.started) { seen.started = true; check(); }
    };
    child.stdout.on('data', seen);
    child.stderr.on('data', seen);
    child.on('error', () => finish({ url: null, why: 'failed' }));
    child.on('exit', () => { finish({ url: null, why: 'failed' }); if (onExit && done) onExit(); });
    giveUp = setTimeout(() => { if (!seen.started) finish({ url: null, why: 'timeout', child }); }, o.connectMs || 40000);
  });
}

function box(lines) {
  const w = Math.max(...lines.map((l) => l.length));
  const bar = '─'.repeat(w + 2);
  return [`┌${bar}┐`, ...lines.map((l) => `│ ${l.padEnd(w)} │`), `└${bar}┘`].join('\n');
}

async function main(argv, env) {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(HELP); return null; }
  if (args.unknown) { process.stderr.write(`Unknown option: ${args.unknown}\n\n${HELP}`); process.exitCode = 2; return null; }

  // Keys may live in jugnu/.env or in the repo's own .env (the same file the rest of Rumi uses).
  loadEnvFile(path.join(__dirname, '.env'), env);
  loadEnvFile(path.join(ROOT, '.env'), env);

  // A hosting service usually says which port to use in PORT.
  const port = Number.isInteger(args.port) && args.port > 0 ? args.port : (Number(env.JUGNU_PORT) || Number(env.PORT) || DEFAULT_PORT);
  // The https address people use when Jugnu is hosted somewhere (no trailing slash).
  const publicUrl = /^https:\/\/[^\s/]+/.test(String(env.JUGNU_PUBLIC_URL || '')) ? String(env.JUGNU_PUBLIC_URL).replace(/\/+$/, '') : null;
  const host = args.host || env.JUGNU_HOST || '127.0.0.1';
  const dataDir = path.resolve(args.data || env.JUGNU_DATA_DIR || path.join(__dirname, 'data'));
  const contentDir = args.content || env.JUGNU_CONTENT_DIR || null;
  const publicDirs = [contentDir && path.resolve(contentDir), path.join(__dirname, 'public')].filter(Boolean);
  const batteryDirs = publicDirs.map((d) => path.join(d, 'sa', 'batteries'));

  // Anyone who can reach the app could see children's results, so outside this computer a code is required. A public
  // address or a code in the settings means "reachable from outside" even when Jugnu itself listens only on this
  // computer, because a proxy or a tunnel in front of it then carries strangers' requests to it.
  const ownCode = String(env.JUGNU_ACCESS_CODE || '').trim();
  if (ownCode && ownCode.length < MIN_CODE) {
    process.stderr.write(`JUGNU_ACCESS_CODE must be at least ${MIN_CODE} characters: children's results sit behind it.\n`);
    process.exitCode = 2;
    return null;
  }
  const exposed = args.phone || !isLoopback(host) || !!publicUrl || !!ownCode;
  const accessCode = exposed ? (ownCode || crypto.randomBytes(9).toString('base64url')) : null;
  const k = accessCode ? `?k=${encodeURIComponent(accessCode)}` : '';

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lib = require('./lib')({ dataDir, batteryDirs, batteryDir: batteryDirs[batteryDirs.length - 1], env });
  const { createApp } = require('./app');
  const app = createApp({ lib, publicDirs, accessCode, secureCookie: args.phone || !!publicUrl, log: env.JUGNU_LOG === 'info' ? (l) => process.stdout.write(`${l}\n`) : null });

  // Marks anything recorded before a restart, and keeps marking as recordings arrive.
  if (lib.scoring.start) lib.scoring.start();

  const server = http.createServer(app.handle);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  }).catch((e) => {
    if (e && e.code === 'EADDRINUSE') {
      process.stderr.write(`Port ${port} is already in use. Is Jugnu already running? Try: node jugnu/server.js --port ${port + 1}\n`);
      process.exit(1);
    }
    throw e;
  });

  const local = `http://localhost:${port}/`;
  const scoring = lib.scoring.status();
  const lines = ['Jugnu is running.', '', `On this computer:  ${local}${k}`];

  let tunnel = null;
  let phoneLink = null;
  if (args.phone) {
    process.stdout.write('Opening a private link for the phone (this can take up to a minute)...\n');
    tunnel = await startTunnel(port, () => process.stdout.write('\nThe phone link has closed. Start Jugnu again with --phone to get a new one.\n'));
    if (tunnel.url) {
      phoneLink = `${tunnel.url}/${k}`;
      lines.push(`On a phone:        ${phoneLink}`);
      lines.push('                   (private link; it stops working when you close Jugnu)');
      if (!tunnel.ready) {
        lines.push('                   The link is slow to come up. If the phone cannot find the site, wait a');
        lines.push('                   minute and try again; if it still cannot, see "Use a phone" in jugnu/README.md.');
      }
    } else if (tunnel.why === 'missing') {
      lines.push('On a phone:        needs the free "cloudflared" tool.');
      lines.push('                   macOS: brew install cloudflared   Windows: winget install Cloudflare.cloudflared');
      lines.push('                   Linux: see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
    } else {
      lines.push('On a phone:        the phone link could not be opened. Check the internet connection and start again,');
      lines.push('                   or see "Use a phone" in jugnu/README.md for another way.');
    }
  } else if (!isLoopback(host)) {
    const ips = Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address);
    if (publicUrl) {
      phoneLink = `${publicUrl}/${k}`;
      lines.push(`On a phone:        ${phoneLink}`);
    } else {
      ips.forEach((ip) => lines.push(`On this network:   http://${ip}:${port}/${k}`));
      lines.push('                   (a phone needs https to use its microphone: use --phone, or put Jugnu');
      lines.push('                   behind https and set JUGNU_PUBLIC_URL)');
    }
  }

  lines.push('');
  if (scoring.ready) lines.push(`AI marking:        on (${scoring.model})`);
  else {
    const miss = scoring.missing || [];
    lines.push('AI marking:        off. Tap and typed answers are still marked; recordings are kept.');
    if (miss.includes('OPENROUTER_API_KEY')) lines.push('                   To turn it on, put OPENROUTER_API_KEY=... in jugnu/.env and start again.');
    if (miss.includes('ffmpeg')) lines.push('                   It also needs ffmpeg (macOS: brew install ffmpeg, Ubuntu: sudo apt install ffmpeg).');
  }
  lines.push(`Tests are kept in: ${dataDir}`);
  lines.push('', 'Press Ctrl+C to stop.');
  process.stdout.write(`\n${box(lines)}\n\n`);

  if (phoneLink) app.setPhoneLink(phoneLink);
  if (args.open && !env.CI) openBrowser(`${local}${k}`);

  const stop = () => {
    if (lib.scoring.stop) lib.scoring.stop();
    if (tunnel && tunnel.child) { try { tunnel.child.kill(); } catch (_) { /* already gone */ } }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return { server, app, lib, port, host, accessCode, tunnel };
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).catch((e) => {
    process.stderr.write(`Jugnu could not start: ${e && e.message ? e.message : e}\n`);
    process.exit(1);
  });
}

module.exports = { main, parseArgs, loadEnvFile, isLoopback, startTunnel, nameExists, DEFAULT_PORT, MIN_CODE };
