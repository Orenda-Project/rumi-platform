'use strict';

/**
 * The static copy of the demo: `node jugnu/build-demo.js <outDir>` writes a folder that runs as plain files under any
 * path of a website. These tests build it into a temporary folder and check, without a browser, that the folder is
 * whole (every file a page, a style sheet or the test names is there), small, and free of addresses that start at the
 * site's root.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const builder = require('../../jugnu/build-demo.js');
const core = require('../../jugnu/public/sa/sa-core.js');
const { pickDemo, clipsOf } = require('../../jugnu/public/demo/demo-pick.js');

const ROOT = path.join(__dirname, '..', '..');
const PUBLIC = path.join(ROOT, 'jugnu', 'public');
const SCRIPT = path.join(ROOT, 'jugnu', 'build-demo.js');

const made = [];
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-demo-')); made.push(d); return d; }
afterAll(() => { while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true }); });

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

const haveStarter = fs.existsSync(path.join(PUBLIC, 'sa', 'batteries', 'sa.coach.G3.A.en.json'));
const d = haveStarter ? describe : describe.skip;

d('the static copy of the demo', () => {
  let out, report, files, names;
  beforeAll(() => {
    out = path.join(tmp(), 'site', 'jugnu');
    report = builder.build(out);
    files = walk(out);
    names = files.map((f) => path.relative(out, f).split(path.sep).join('/'));
  });

  test('the report counts what was written', () => {
    expect(report.files).toBe(files.length);
    expect(report.bytes).toBe(files.reduce((n, f) => n + fs.statSync(f).size, 0));
    expect(report.langs.length).toBeGreaterThan(0);
  });

  test('it holds the demo, the three engine files and their style sheet, the art, the font and the test', () => {
    expect(names).toEqual(expect.arrayContaining([
      'demo/build.json', 'demo/index.html', 'demo/demo.css', 'demo/demo.js', 'demo/demo-pick.js', 'demo/demo-notes.js', 'demo/stage.html', 'demo/stage.js',
      'sa/sa.css', 'sa/sa-core.js', 'sa/sa-voice.js', 'sa/sa-ui.js',
      'coach/coach.css',
      'wq/jugnu_hello.webp', 'wq/jugnu_celebrate.webp', 'wq/jugnu_sleep.webp', 'wq/fonts/wq-nastaliq-6.woff2',
      'sa/batteries/sa.coach.G3.A.en.json',
    ]));
    // the font's licence travels with the font
    expect(names.some((n) => /^wq\/fonts\/OFL/.test(n))).toBe(true);
  });

  test('it leaves out the recorder, the upload queue, the store, the real child\'s page and the coach\'s live pages', () => {
    for (const n of names) {
      expect(n).not.toMatch(/sa-(rec|sync|store|mic|engine|page|offline)\.js$|sink-coach\.js$|sw\.js$|play\.html$/);
      expect(n).not.toMatch(/^coach\/(?!coach\.css$)/);
      expect(n).not.toMatch(/\.(md|map)$|^\./);
    }
  });

  test('it carries exactly the voice clips the demo can play, with their word timings', () => {
    const want = new Set();
    for (const lang of report.langs) {
      const test = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'sa', 'batteries', `sa.coach.G3.A.${lang}.json`), 'utf8'));
      for (const c of clipsOf(pickDemo(test, { lang, core }).battery)) if (fs.existsSync(path.join(PUBLIC, c))) want.add(c);
    }
    const got = names.filter((n) => /\.(mp3|m4a|ogg|wav|webm)$/.test(n));
    expect(got.sort()).toEqual([...want].sort());
    expect(got.length).toBeGreaterThan(10);
    // a timing file is there only beside a clip that is there
    for (const n of names.filter((x) => /^sa\/v\d+\/(en|ur)\/[^/]+\.json$/.test(x))) expect(names).toContain(n.replace(/\.json$/, '.mp3'));
  });

  test('no address in it starts at the site\'s root', () => {
    for (const f of files.filter((x) => /\.(html|css|js|json)$/.test(x))) {
      const text = fs.readFileSync(f, 'utf8');
      expect({ file: path.relative(out, f), found: text.match(/["'(=\s]\/(?:sa|wq|coach|demo)\/[A-Za-z0-9_.-]*/g) || [] }).toEqual({ file: path.relative(out, f), found: [] });
    }
  });

  test('the font is found from both style sheets', () => {
    for (const css of ['sa/sa.css', 'coach/coach.css']) {
      const text = fs.readFileSync(path.join(out, css), 'utf8');
      const urls = [...text.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/["']/g, '')).filter((u) => !u.startsWith('data:'));
      expect(urls.length).toBeGreaterThan(0);
      for (const u of urls) expect(fs.existsSync(path.resolve(out, path.dirname(css), u))).toBe(true);
    }
  });

  test('every file a page names is in the folder', () => {
    for (const f of files.filter((x) => x.endsWith('.html'))) {
      const text = fs.readFileSync(f, 'utf8');
      const base = /<base href="([^"]+)"/.exec(text);
      const from = base ? path.resolve(path.dirname(f), base[1]) : path.dirname(f);
      for (const m of text.matchAll(/\b(?:src|href)\s*=\s*"([^"]*)"/g)) {
        const r = m[1];
        if (/^https:\/\/github\.com\//.test(r) || r.startsWith('#') || (base && r === base[1])) continue;
        const target = path.resolve(from, r.split(/[?#]/)[0]);
        expect(target.startsWith(out + path.sep)).toBe(true);
        expect({ page: path.relative(out, f), names: r, found: fs.existsSync(target) }).toEqual({ page: path.relative(out, f), names: r, found: true });
      }
    }
  });

  test('no file is over 1 MB and the whole folder is under 3 MB', () => {
    for (const f of files) expect(fs.statSync(f).size).toBeLessThanOrEqual(1024 * 1024);
    expect(report.bytes).toBeLessThan(3 * 1024 * 1024);
  });

  test('check() passes on a fresh build and names what is wrong in a spoiled one', () => {
    expect(builder.check(out)).toEqual([]);
    const css = path.join(out, 'sa', 'sa.css');
    fs.appendFileSync(css, '\n.x{background:url(/wq/jugnu_idle.webp)}\n');
    fs.writeFileSync(path.join(out, 'demo', 'big.bin'), Buffer.alloc(1024 * 1024 + 1));
    const problems = builder.check(out);
    expect(problems.some((p) => /sa\/sa\.css/.test(p) && /\/wq\//.test(p))).toBe(true);
    expect(problems.some((p) => /big\.bin/.test(p) && /1 MB/.test(p))).toBe(true);
  });

  test('building twice gives the same files', () => {
    const again = path.join(tmp(), 'again');
    const second = builder.build(again);
    expect(second.files).toBe(report.files);
    const a = walk(again).map((f) => path.relative(again, f)).sort();
    // big.bin was added by the test above
    expect(a).toEqual(names.filter((n) => n !== 'demo/big.bin').map((n) => n.split('/').join(path.sep)).sort());
  });
});

d('the command', () => {
  test('writes the folder and prints the file count and the size', () => {
    const out = path.join(tmp(), 'out');
    const r = spawnSync(process.execPath, [SCRIPT, out], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\d+ files/);
    expect(r.stdout).toMatch(/\d+(\.\d+)? (KB|MB)/);
    expect(fs.existsSync(path.join(out, 'demo', 'index.html'))).toBe(true);
  });

  test('--check reads a built folder and fails on a bad one', () => {
    const out = path.join(tmp(), 'out');
    builder.build(out);
    expect(spawnSync(process.execPath, [SCRIPT, out, '--check'], { encoding: 'utf8' }).status).toBe(0);
    fs.appendFileSync(path.join(out, 'demo', 'demo.css'), '\n.y{background:url(/sa/x.png)}\n');
    const bad = spawnSync(process.execPath, [SCRIPT, out, '--check'], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/demo\.css/);
  });

  test('without a folder it explains itself and writes nothing', () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/node jugnu\/build-demo\.js <outDir>/);
  });

  test('it refuses to write into the repo\'s own public folder', () => {
    const r = spawnSync(process.execPath, [SCRIPT, PUBLIC], { encoding: 'utf8' });
    expect(r.status).toBe(2);
  });

  test('a folder it made before is written again cleanly; any other folder that is not empty is left alone', () => {
    const out = path.join(tmp(), 'out');
    const first = builder.build(out);
    // a clip from an older build that the test no longer names
    const stale = path.join(out, 'sa', 'v4', 'en', 'gone.mp3');
    fs.writeFileSync(stale, 'old');
    const manifest = path.join(out, 'demo', 'build.json');
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    m.files.push('sa/v4/en/gone.mp3');
    fs.writeFileSync(manifest, JSON.stringify(m));
    const second = builder.build(out);
    expect(fs.existsSync(stale)).toBe(false);
    expect(second.files).toBe(first.files);
    expect(walk(out)).toHaveLength(first.files);

    const other = tmp();
    fs.writeFileSync(path.join(other, 'keep.txt'), 'mine');
    expect(() => builder.build(other)).toThrow(/not empty/);
    expect(fs.readFileSync(path.join(other, 'keep.txt'), 'utf8')).toBe('mine');
    expect(fs.readdirSync(other)).toEqual(['keep.txt']);
  });
});
