'use strict';

/**
 * The demo page is public and makes three promises a visitor cannot check for themselves, so these tests do:
 *   1. it asks nothing of any other site (no fonts, scripts or counters from elsewhere), with one link out: the code;
 *   2. it never opens the microphone and never keeps or sends anything: it loads the runner, the voice and the
 *      screens of the real test, and none of the files that record, store or upload;
 *   3. it uses only addresses relative to its own folder, so it works under any path of a website.
 * The files are read as text; no browser is needed.
 */

const fs = require('fs');
const path = require('path');

const JUGNU = path.join(__dirname, '..', '..', 'jugnu');
const DEMO = path.join(JUGNU, 'public', 'demo');
const CODE_LINK = 'https://github.com/Orenda-Project/rumi-platform/tree/main/jugnu';

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const rel = (f) => path.relative(JUGNU, f).split(path.sep).join('/');
const read = (f) => fs.readFileSync(f, 'utf8');

const TEXT = /\.(html|css|js|json|md|svg|txt)$/;
const demoFiles = walk(DEMO);
const textFiles = demoFiles.filter((f) => TEXT.test(f)).concat([path.join(JUGNU, 'build-demo.js')]);
const html = demoFiles.filter((f) => f.endsWith('.html'));
const scripts = demoFiles.filter((f) => f.endsWith('.js'));

/** src, href, action and poster values of an HTML file. */
function refs(text) {
  return [...text.matchAll(/\b(?:src|href|action|poster|data)\s*=\s*"([^"]*)"/g)].map((m) => m[1]);
}

describe('the demo folder', () => {
  test('holds the page, its stage, and only text files and pictures', () => {
    const names = demoFiles.map((f) => path.relative(DEMO, f));
    expect(names).toEqual(expect.arrayContaining(['index.html', 'demo.css', 'demo.js', 'stage.html', 'stage.js', 'demo-pick.js', 'demo-notes.js']));
    for (const f of demoFiles) expect(f).toMatch(/\.(html|css|js|md|svg|webp|png)$/);
  });
});

describe('promise 1: nothing from any other site', () => {
  test.each(textFiles.map((f) => [rel(f), f]))('%s names no other site, apart from the link to the code', (_name, f) => {
    const text = read(f).split(CODE_LINK).join('');
    // any scheme://host, and any //host that starts a reference
    expect(text.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`)<]*/gi) || []).toEqual([]);
    expect(text.match(/(?:["'(=]|url\()\s*\/\/[a-z0-9.-]+\.[a-z]{2,}/gi) || []).toEqual([]);
  });

  test('the link to the code is on the page, once, and opens without telling the other site where the visitor came from', () => {
    const all = textFiles.map(read).join('\n');
    expect(all).toContain(CODE_LINK);
    const page = read(path.join(DEMO, 'index.html')) + read(path.join(DEMO, 'demo.js'));
    expect(page).toMatch(/rel="noopener noreferrer"|rel', 'noopener noreferrer'|rel: 'noopener noreferrer'/);
  });

  test.each(html.map((f) => [rel(f), f]))('%s sends no referrer and loads no script or style written into the page from elsewhere', (_name, f) => {
    const text = read(f);
    expect(text).toMatch(/<meta name="referrer" content="no-referrer">/);
    expect(text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>\s*\S/); // no script written into the page
    expect(text).not.toMatch(/\bon[a-z]+\s*=\s*"/); // no handler written into a tag
  });

  test.each(scripts.map((f) => [rel(f), f]))('%s makes only plain reads of files beside it', (_name, f) => {
    const text = read(f);
    expect(text).not.toMatch(/sendBeacon|XMLHttpRequest|WebSocket|EventSource|importScripts|\bimport\s*\(/);
    expect(text).not.toMatch(/method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)/i);
    expect(text).not.toMatch(/\beval\s*\(|new Function\s*\(/);
  });
});

describe('promise 2: no microphone, nothing kept, nothing sent', () => {
  const stage = read(path.join(DEMO, 'stage.html'));
  const loaded = refs(stage).map((r) => r.split('/').pop());

  test('the stage loads the runner, the voice and the screens of the real test', () => {
    expect(loaded).toEqual(expect.arrayContaining(['sa.css', 'sa-core.js', 'sa-voice.js', 'sa-ui.js', 'stage.js']));
  });

  test('the stage never loads the recorder, the upload queue, the phone\'s store or anything built on them', () => {
    for (const no of ['sa-rec.js', 'sa-sync.js', 'sa-store.js', 'sa-mic.js', 'sa-engine.js', 'sa-page.js', 'sa-offline.js', 'sink-coach.js', 'sw.js']) {
      expect(loaded).not.toContain(no);
      expect(stage).not.toContain(no);
    }
  });

  test.each(html.map((f) => [rel(f), f]))('%s loads none of them either', (_name, f) => {
    expect(read(f)).not.toMatch(/sa-(rec|sync|store|mic|engine|page|offline)\.js|sink-coach\.js|sw\.js/);
  });

  test.each(scripts.map((f) => [rel(f), f]))('%s never asks for the microphone and never keeps anything in the browser', (_name, f) => {
    const text = read(f);
    expect(text).not.toMatch(/getUserMedia|mediaDevices|MediaRecorder|AudioContext|webkitSpeechRecognition|SpeechRecognition/);
    expect(text).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|serviceWorker|caches\./);
  });

  test('the screens are told there is no level meter, so they cannot open the microphone for one', () => {
    // sa-ui.js looks for a microphone level meter of its own unless the page passes micLevel (even as null).
    expect(read(path.join(DEMO, 'stage.js'))).toMatch(/micLevel:\s*null/);
  });

  test('the page says so', () => {
    const page = read(path.join(DEMO, 'index.html')) + read(path.join(DEMO, 'demo.js')) + read(path.join(DEMO, 'demo-notes.js'));
    expect(page).toMatch(/microphone is never opened/);
    expect(page).toMatch(/In a real test the phone is recording now\. In this demo the microphone stays off\./);
  });
});

describe('promise 3: it works under any path', () => {
  test.each(html.map((f) => [rel(f), f]))('%s uses only addresses relative to its own folder', (_name, f) => {
    for (const r of refs(read(f))) {
      if (r === CODE_LINK || r.startsWith('#')) continue;
      expect(r).not.toMatch(/^\//); // not from the site's root
      expect(r).not.toMatch(/^[a-z][a-z0-9+.-]*:/i); // not a full address
    }
  });

  test.each(textFiles.filter((f) => /\.(html|css|js)$/.test(f) && !f.endsWith('build-demo.js')).map((f) => [rel(f), f]))('%s has no address that starts at the site\'s root', (_name, f) => {
    expect(read(f).match(/["'(=]\s*\/(?:sa|wq|coach|demo|jugnu)\//g) || []).toEqual([]);
  });

  test('every file the pages name is in the repo', () => {
    for (const f of html) {
      // the stage borrows the folder of the real child's page as its base, so its addresses are read from there
      const base = /<base href="([^"]+)"/.exec(read(f));
      const from = base ? path.resolve(path.dirname(f), base[1]) : path.dirname(f);
      for (const r of refs(read(f))) {
        if (r === CODE_LINK || r.startsWith('#') || (base && r === base[1])) continue;
        const target = path.resolve(from, r.split(/[?#]/)[0]);
        expect({ page: rel(f), names: r, found: fs.existsSync(target) }).toEqual({ page: rel(f), names: r, found: true });
      }
    }
  });
});

describe('a public repo: nothing internal in these files', () => {
  // The two addresses that must never appear, spelled in pieces so that this file does not hold them either.
  const sites = [['hello', 'rumi', '.ai'].join(''), ['taleem', 'abad', '.com'].join('')];
  // A word that marks an internal decision log, spelled in pieces for the same reason.
  const decisionLog = new RegExp(`${['RUL', 'ING'].join('')}\\s*#?\\d*`);

  test.each(textFiles.map((f) => [rel(f), f]))('%s', (_name, f) => {
    const text = read(f);
    expect(text).not.toMatch(/\bbd-[a-z0-9]{3,}\b/i); // work-ticket ids
    expect(text).not.toMatch(/\b(?:BUG|FEAT|PROJ|RES|CARD)-\d+\b/);
    expect(text).not.toMatch(/\bround \d+\b/i);
    expect(text).not.toMatch(decisionLog);
    expect(text).not.toMatch(/\/Users\/|\/home\/[a-z]|C:\\\\Users/);
    for (const s of sites) expect(text.toLowerCase()).not.toContain(s);
    expect(text).not.toMatch(/\+\d[\d\s-]{8,}\d/); // a phone number
    expect(text).not.toMatch(/revolutionary|AI-powered|chatbot/i);
    expect(text).not.toMatch(/sk-or-|api[_-]?key\s*[:=]\s*['"][A-Za-z0-9]/i);
  });
});
