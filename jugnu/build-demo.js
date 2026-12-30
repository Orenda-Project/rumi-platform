#!/usr/bin/env node
'use strict';

/**
 * Writes a copy of the demo page that runs as plain files, under any folder of any website.
 *
 *   node jugnu/build-demo.js <outDir>            write the folder
 *   node jugnu/build-demo.js <outDir> --check    check a folder that is already written (writes nothing)
 *   node jugnu/build-demo.js <outDir> --form sa.coach.G3.A     another test from jugnu/public/sa/batteries
 *
 * Put the folder anywhere on a web server and open <folder>/demo/. Nothing in it needs Jugnu's own server.
 *
 * What goes in:
 *   demo/    the demo page itself (jugnu/public/demo)
 *   sa/      only the files of the real test that the demo's stage loads (the runner, the voice, the screens and
 *            their style sheet), the test file for each language, and exactly the voice clips that the demo's short
 *            cut of the test can play, each with its word timings when it has them
 *   coach/   the coach's style sheet (the demo shows copies of the coach's two screens)
 *   wq/      Jugnu's pictures, the Urdu font and the font's licence
 * The recorder, the upload queue, the phone's store, the real child's page and the coach's live pages stay out.
 *
 * Inside the repo some files name others from the site's root (/wq/fonts/…, '/wq/'). In the copy every such address
 * is made relative, so the folder does not have to sit at the root of a site.
 *
 * A folder made by this command can be written again: the files of the earlier build are removed first (they are
 * listed in demo/build.json). Any other folder that is not empty is left alone.
 *
 * No dependencies. The same test file always gives the same folder, byte for byte.
 */

const fs = require('fs');
const path = require('path');

const JUGNU = __dirname;
const PUBLIC = path.join(JUGNU, 'public');
const DEFAULT_FORM = 'sa.coach.G3.A';
const FORM_RX = /^sa\.coach\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?$/;
const LANGS = ['en', 'ur'];
const MANIFEST = 'demo/build.json';
const MAX_FILE_BYTES = 1024 * 1024;
const AIM_BYTES = 3 * 1024 * 1024;
// files whose text may name other files
const TEXT_RX = /\.(html|css|js)$/;
// an address that starts at the site's root and points into one of Jugnu's public folders
const ROOT_ADDRESS = /(^|[\s"'(=,])\/(sa|wq|coach|demo)\//gm;
const ROOT_ADDRESS_SHOWN = /(?:^|[\s"'(=,])\/(?:sa|wq|coach|demo)\/[A-Za-z0-9_.\/-]*/gm;

const core = require('./public/sa/sa-core.js');
const { pickDemo, clipsOf } = require('./public/demo/demo-pick.js');

class BuildError extends Error {}

const posix = (p) => p.split(path.sep).join('/');

function walk(dir) {
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  return names
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** True when a file is inside a folder (or is the folder). */
function inside(file, dir) {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The files an HTML page names (src, href), as paths on disk. root: the folder that plays the site's root. */
function pageNames(htmlFile, root) {
  const text = fs.readFileSync(htmlFile, 'utf8');
  const base = /<base href="([^"]+)"/.exec(text);
  const from = base ? path.resolve(path.dirname(htmlFile), base[1]) : path.dirname(htmlFile);
  const out = [];
  for (const m of text.matchAll(/\b(?:src|href)\s*=\s*"([^"]*)"/g)) {
    const ref = m[1].split(/[?#]/)[0];
    if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || (base && m[1] === base[1])) continue;
    out.push({ ref: m[1], file: ref.startsWith('/') ? path.join(root, ref) : path.resolve(from, ref) });
  }
  return out;
}

/** The files a style sheet names with url(…), as paths on disk. */
function sheetNames(cssFile, root) {
  const text = fs.readFileSync(cssFile, 'utf8');
  const out = [];
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    const ref = m[2].split(/[?#]/)[0];
    if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) continue;
    out.push({ ref: m[2], file: ref.startsWith('/') ? path.join(root, ref) : path.resolve(path.dirname(cssFile), ref) });
  }
  return out;
}

/** The test file of each language that exists, read from jugnu/public/sa/batteries. */
function testFiles(form) {
  const out = [];
  for (const lang of LANGS) {
    const rel = `sa/batteries/${form}.${lang}.json`;
    let test = null;
    try { test = JSON.parse(fs.readFileSync(path.join(PUBLIC, rel), 'utf8')); } catch (_) { test = null; }
    if (test && Array.isArray(test.tasks)) out.push({ lang, rel, test });
  }
  return out;
}

/** Every file of the copy, as paths relative to jugnu/public, and what was noticed on the way. */
function plan(form) {
  const want = new Set();
  const add = (file) => {
    if (!inside(file, PUBLIC)) throw new BuildError(`A demo file names ${posix(path.relative(JUGNU, file))}, which is outside jugnu/public.`);
    if (!fs.existsSync(file)) throw new BuildError(`A demo file names ${posix(path.relative(PUBLIC, file))}, which is not there.`);
    want.add(posix(path.relative(PUBLIC, file)));
  };

  // 1. the demo page itself, and every file its pages name (the engine files of the stage come in here)
  const demo = walk(path.join(PUBLIC, 'demo')).filter((f) => /\.(html|css|js|webp|png|svg)$/.test(f));
  if (!demo.some((f) => path.basename(f) === 'index.html')) throw new BuildError('jugnu/public/demo/index.html is not there.');
  demo.forEach(add);
  for (const page of demo.filter((f) => f.endsWith('.html'))) pageNames(page, PUBLIC).forEach((n) => add(n.file));

  // 2. Jugnu's pictures (the screens choose one by its mood while the test runs) and the font with its licence
  walk(path.join(PUBLIC, 'wq')).filter((f) => /\.webp$/.test(f) && path.dirname(f) === path.join(PUBLIC, 'wq')).forEach(add);
  walk(path.join(PUBLIC, 'wq', 'fonts')).forEach(add);

  // 3. whatever the style sheets name
  for (const rel of [...want].filter((r) => r.endsWith('.css'))) sheetNames(path.join(PUBLIC, rel), PUBLIC).forEach((n) => add(n.file));

  // 4. the test, and the clips the demo's cut of it can play
  const tests = testFiles(form);
  if (!tests.length) throw new BuildError(`No test file ${form}.en.json or ${form}.ur.json in jugnu/public/sa/batteries. Build the test first: node jugnu/build-test.js`);
  const clips = new Set();
  const notOnDisk = new Set();
  let picks = false;
  for (const t of tests) {
    want.add(t.rel);
    const cut = pickDemo(t.test, { lang: t.lang, core });
    if (!cut.order.length) throw new BuildError(`${t.rel} has no task the demo can run.`);
    if (cut.battery.tasks.some((x) => x.kind === 'pick')) picks = true;
    for (const clip of clipsOf(cut.battery)) {
      const file = path.join(PUBLIC, clip);
      if (!inside(file, PUBLIC)) continue;
      if (!fs.existsSync(file)) { notOnDisk.add(clip); continue; }
      clips.add(clip);
      // the words of a line light up as Jugnu says them when the clip has a timing file beside it
      const timing = clip.replace(/\.[A-Za-z0-9]+$/, '.json');
      if (fs.existsSync(path.join(PUBLIC, timing))) want.add(timing);
    }
  }
  clips.forEach((c) => want.add(c));
  // a listen-and-tap task reads where the voice starts in each of its clips from this one file
  if (picks && fs.existsSync(path.join(PUBLIC, 'sa', 'v5', 'prompt_timings.json'))) want.add('sa/v5/prompt_timings.json');

  return { files: [...want].sort(), langs: tests.map((t) => t.lang), clips: clips.size, notOnDisk: [...notOnDisk].sort() };
}

/** A text file as it goes into the copy: addresses from the site's root become relative ones. */
function relocate(text) {
  // every text file of the copy sits one folder below the copy's top (demo/, sa/, coach/), so ../ reaches the top
  return text.replace(ROOT_ADDRESS, '$1../$2/');
}

/** Removes the files an earlier build wrote, or refuses a folder this command did not make. */
function makeRoom(outDir) {
  if (!fs.existsSync(outDir)) return;
  if (!fs.statSync(outDir).isDirectory()) throw new BuildError(`${outDir} is a file, not a folder.`);
  if (!fs.readdirSync(outDir).length) return;
  let before = null;
  try { before = JSON.parse(fs.readFileSync(path.join(outDir, MANIFEST), 'utf8')); } catch (_) { before = null; }
  if (!before || before.made_by !== 'jugnu/build-demo.js' || !Array.isArray(before.files)) {
    throw new BuildError(`${outDir} is not empty and was not made by this command. Give a new folder.`);
  }
  for (const rel of before.files.concat([MANIFEST])) {
    const file = path.resolve(outDir, rel);
    if (!inside(file, outDir) || file === outDir) continue;
    try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
  }
}

function build(outDir, options) {
  const form = (options && options.form) || DEFAULT_FORM;
  if (!FORM_RX.test(form)) throw new BuildError(`"${form}" is not a test id. It looks like ${DEFAULT_FORM}.`);
  const out = path.resolve(outDir);
  if (inside(out, PUBLIC) || inside(PUBLIC, out)) throw new BuildError('Give a folder outside the repo\'s own jugnu/public folder.');
  const p = plan(form);
  makeRoom(out);

  let bytes = 0;
  let largest = { file: null, bytes: 0 };
  const write = (rel, body) => {
    const file = path.join(out, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    bytes += body.length;
    if (body.length > largest.bytes) largest = { file: rel, bytes: body.length };
  };
  for (const rel of p.files) {
    const from = path.join(PUBLIC, rel);
    write(rel, TEXT_RX.test(rel) ? Buffer.from(relocate(fs.readFileSync(from, 'utf8')), 'utf8') : fs.readFileSync(from));
  }
  write(MANIFEST, Buffer.from(`${JSON.stringify({ made_by: 'jugnu/build-demo.js', form, langs: p.langs, files: p.files }, null, 1)}\n`, 'utf8'));
  return { out, form, langs: p.langs, files: p.files.length + 1, bytes, clips: p.clips, largest, notOnDisk: p.notOnDisk };
}

/** What is wrong with a written folder: a list of plain sentences, empty when all is well. */
function check(outDir) {
  const out = path.resolve(outDir);
  const problems = [];
  const files = walk(out);
  if (!files.length) return [`${outDir} is empty or is not there.`];
  const rel = (f) => posix(path.relative(out, f));
  if (!fs.existsSync(path.join(out, 'demo', 'index.html'))) problems.push('demo/index.html is missing.');

  for (const f of files) {
    const size = fs.statSync(f).size;
    if (size > MAX_FILE_BYTES) problems.push(`${rel(f)} is ${size} bytes: over 1 MB.`);
    if (!/\.(html|css|js|json)$/.test(f)) continue;
    const found = fs.readFileSync(f, 'utf8').match(ROOT_ADDRESS_SHOWN);
    if (found) problems.push(`${rel(f)} names a file from the site's root: ${[...new Set(found.map((s) => s.trim().replace(/^["'(=,]/, '')))].slice(0, 3).join(', ')}`);
  }
  // every file a page or a style sheet names is in the folder
  for (const f of files.filter((x) => x.endsWith('.html'))) {
    for (const n of pageNames(f, out)) {
      if (!inside(n.file, out)) problems.push(`${rel(f)} names ${n.ref}, which is outside the folder.`);
      else if (!fs.existsSync(n.file)) problems.push(`${rel(f)} names ${n.ref}, which is not in the folder.`);
    }
  }
  for (const f of files.filter((x) => x.endsWith('.css'))) {
    for (const n of sheetNames(f, out)) {
      if (!inside(n.file, out) || !fs.existsSync(n.file)) problems.push(`${rel(f)} names ${n.ref}, which is not in the folder.`);
    }
  }
  // every clip the demo's cut of each test can play is in the folder
  for (const f of files.filter((x) => /sa[\\/]batteries[\\/][^\\/]+\.(en|ur)\.json$/.test(x))) {
    let test = null;
    try { test = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { problems.push(`${rel(f)} cannot be read.`); continue; }
    const lang = /\.(en|ur)\.json$/.exec(f)[1];
    for (const clip of clipsOf(pickDemo(test, { lang, core }).battery)) {
      // a clip the repo itself does not have is not this folder's fault: the phone's own voice reads that line
      if (!fs.existsSync(path.join(out, clip)) && fs.existsSync(path.join(PUBLIC, clip))) problems.push(`${clip} can be played by the demo but is not in the folder.`);
    }
  }
  return problems;
}

function size(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function main(argv) {
  const say = (s) => process.stdout.write(`${s}\n`);
  const warn = (s) => process.stderr.write(`${s}\n`);
  const usage = 'Use: node jugnu/build-demo.js <outDir> [--check] [--form <test id>]';
  let outDir = null;
  let checkOnly = false;
  let form = DEFAULT_FORM;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { say(usage); return 0; }
    if (a === '--check') checkOnly = true;
    else if (a === '--form') { i += 1; form = argv[i]; }
    else if (a.startsWith('--form=')) form = a.slice(7);
    else if (a.startsWith('-')) { warn(`Unknown option: ${a}\n${usage}`); return 2; }
    else if (outDir == null) outDir = a;
    else { warn(usage); return 2; }
  }
  if (!outDir) { warn(usage); return 2; }

  if (checkOnly) {
    const problems = check(outDir);
    const files = walk(path.resolve(outDir));
    const bytes = files.reduce((n, f) => n + fs.statSync(f).size, 0);
    if (problems.length) {
      warn(`The folder ${outDir} is not right:`);
      for (const p of problems) warn(`  - ${p}`);
      return 1;
    }
    say(`ok: ${files.length} files, ${size(bytes)} (${bytes} bytes). No address from the site's root, no file over 1 MB.`);
    if (bytes > AIM_BYTES) say(`Note: the folder is over ${size(AIM_BYTES)}.`);
    return 0;
  }

  let r;
  try { r = build(outDir, { form }); } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    warn(`The demo was NOT written. ${e.message}`);
    return 2;
  }
  say(`Wrote the demo to ${outDir}`);
  say(`  ${r.files} files, ${size(r.bytes)} (${r.bytes} bytes)`);
  say(`  test ${r.form}, Jugnu speaks: ${r.langs.join(', ')}; ${r.clips} voice clips`);
  say(`  largest file: ${r.largest.file} (${size(r.largest.bytes)})`);
  if (r.notOnDisk.length) say(`  ${r.notOnDisk.length} clips the test names are not in the repo (the phone's own voice reads those lines): ${r.notOnDisk.slice(0, 5).join(', ')}${r.notOnDisk.length > 5 ? ' …' : ''}`);
  if (r.bytes > AIM_BYTES) say(`  Note: the folder is over ${size(AIM_BYTES)}.`);
  const problems = check(outDir);
  if (problems.length) {
    warn('The folder was written, but it is not right:');
    for (const p of problems) warn(`  - ${p}`);
    return 1;
  }
  say('  checked: no address from the site\'s root, no file over 1 MB, every file a page names is there.');
  say(`Put the folder on any web server and open ${posix(path.join(path.basename(path.resolve(outDir)), 'demo'))}/`);
  return 0;
}

if (require.main === module) {
  // piped into a command that stops reading early (head, for one): stop quietly
  process.stdout.on('error', (e) => { if (e && e.code === 'EPIPE') process.exit(0); throw e; });
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { build, check, plan, relocate, BuildError };
