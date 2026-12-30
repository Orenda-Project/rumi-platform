'use strict';

/**
 * The whole test, as a coach and a child go through it, in a real browser against the real local app:
 * start page → microphone check → the child's page (sound check, practice, the tasks) → hand back → results.
 *
 * It takes a few minutes, because Jugnu really speaks and the clocks really run, so it is not part of `npm test`.
 * Run it before a release:
 *
 *   JUGNU_BROWSER_TEST=1 node tests/run.js tests/jugnu/browser-flow
 *
 * It needs Chrome and the `playwright-core` package (installed with `npm ci` inside bot/, or anywhere else if
 * JUGNU_PLAYWRIGHT gives its folder). Without them it skips.
 * JUGNU_BROWSER_PART picks the part of the test (default "Maths: numbers"); JUGNU_BROWSER_WAV is a spoken .wav
 * file to play into the browser's microphone, which the read-aloud parts need.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function playwright() {
  for (const p of [process.env.JUGNU_PLAYWRIGHT, 'playwright-core', path.join(ROOT, 'bot', 'node_modules', 'playwright-core')].filter(Boolean)) {
    try { return require(p); } catch (_) { /* try the next place */ }
  }
  return null;
}

const pw = process.env.JUGNU_BROWSER_TEST === '1' ? playwright() : null;
const run = pw ? test : test.skip;

run('a coach starts a test, the child takes it, and the results page shows what the child did', async () => {
  const { main } = require('../../jugnu/server');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-browser-'));
  const port = 4800 + Math.floor(Math.random() * 150);
  const part = process.env.JUGNU_BROWSER_PART || 'Maths: numbers';
  const wav = process.env.JUGNU_BROWSER_WAV || null;
  const started = await main(['--no-open', '--port', String(port), '--data', dataDir], { PATH: process.env.PATH, JUGNU_SCORING: 'off' });
  const base = `http://127.0.0.1:${port}`;
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'];
  if (wav) args.push(`--use-file-for-fake-audio-capture=${wav}`);
  const exe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || null;
  const browser = await pw.chromium.launch(Object.assign({ headless: true, args }, exe ? { executablePath: exe } : { channel: 'chrome' }));
  const problems = [];
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, permissions: ['microphone'] });
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`); });

    // The coach's start page
    await page.goto(`${base}/coach/`);
    await page.waitForSelector('#blocks .chip');
    await page.fill('#first-name', 'Sara');
    await page.locator('#langs .chip', { hasText: 'English' }).click();
    await page.locator('#blocks .chip', { hasText: part }).first().click();
    await page.click('#go');
    await page.waitForSelector('#mic:not([hidden])');
    await page.click('#mic-go');

    // The child's page
    await page.waitForURL(/\/sa\/play\.html/, { timeout: 20000 });
    await page.waitForFunction(() => window.__sae, null, { timeout: 20000 });
    await page.evaluate(() => { window.__said = ''; window.__sae.on('audio', (a) => { if (a && a.speaking) window.__said = a.text; }); });
    const seen = new Set();
    const root = page.locator('#sae-root');
    const deadline = Date.now() + 9 * 60 * 1000;
    let still = 0;
    let last = '';
    while (Date.now() < deadline && !/\/coach\/results/.test(page.url())) {
      await page.waitForTimeout(350);
      const s = await page.evaluate(() => {
        const e = window.__sae;
        if (!e) return null;
        const v = e.runner.view() || {};
        return { phase: v.phase, task: v.task && v.task.id, said: window.__said, text: document.querySelector('#sae-root').innerText.slice(0, 80) };
      }).catch(() => null);
      if (!s) continue;
      seen.add(s.phase);
      const key = `${s.phase}|${s.task}|${s.text}`;
      still = key === last ? still + 1 : 0;
      last = key;
      // the hand-back screen: the coach holds the top-left corner for three seconds
      if (s.phase === 'battery_end') {
        if (still > 4) { await page.mouse.move(16, 16); await page.mouse.down(); await page.waitForTimeout(3400); await page.mouse.up(); await page.waitForTimeout(800); }
        continue;
      }
      // the sound check: tap the picture Jugnu named
      if (s.phase === 'audio_check' && s.said) {
        const named = root.locator('button.sae-pic', { hasText: s.said });
        if (await named.count()) { await named.first().click({ timeout: 500 }).catch(() => {}); continue; }
      }
      const next = root.locator('button.sae-primary:visible:not([disabled])');
      if (await next.count()) { await next.first().click({ timeout: 500 }).catch(() => {}); continue; }
      const key1 = root.locator('button.sae-key:visible:not([disabled])');
      if (await key1.count()) { await key1.nth(2).click({ timeout: 500 }).catch(() => {}); continue; }
      const tile = root.locator('button.sae-opt:visible:not([disabled]), button.sae-pic:visible:not([disabled]), button.sae-bubble:visible:not([disabled])');
      if (await tile.count()) await tile.first().click({ timeout: 500 }).catch(() => {});
    }

    // The results page
    expect(page.url()).toMatch(/\/coach\/results\.html\?s=/);
    await page.waitForSelector('#tasks:not([hidden]) .task', { timeout: 20000 });
    const tasks = await page.locator('#tasks .task').count();
    expect(tasks).toBeGreaterThan(0);
    expect(await page.locator('#who').innerText()).toMatch(/^Sara · Grade 3$/);
    for (const phase of ['battery_intro', 'audio_check', 'instruction', 'practice', 'running', 'task_end', 'battery_end']) expect([...seen]).toContain(phase);

    // What the server kept
    const state = await fetch(`${base}/jugnu/api/state`).then((r) => r.json());
    expect(state.sessions).toHaveLength(1);
    const results = await fetch(`${base}/jugnu/api/sessions/${state.sessions[0].id}/results`).then((r) => r.json());
    expect(results.tasks.length).toBe(tasks);
    expect(results.tasks.some((t) => t.summary && t.summary.marked_by === 'phone')).toBe(part.startsWith('Maths'));
    expect(problems).toEqual([]);
  } finally {
    await browser.close();
    started.server.closeAllConnections();
    await new Promise((r) => started.server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}, 12 * 60 * 1000);

test('the browser run is opt-in, and says how to turn it on', () => {
  const src = fs.readFileSync(__filename, 'utf8');
  expect(src).toMatch(/JUGNU_BROWSER_TEST=1 node tests\/run\.js tests\/jugnu\/browser-flow/);
});
