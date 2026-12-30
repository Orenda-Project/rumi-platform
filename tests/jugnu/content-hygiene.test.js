'use strict';
/**
 * The starter test's content is public: nothing in it may point back to where a private item came from, name a work
 * ticket, a person, a place or an organisation of the team that wrote it, or carry a path, a link or a phone number.
 * Covers the editable content, the built test files, the clip index files, the builder and these content tests.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const JUGNU = path.join(ROOT, 'jugnu');
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

function walk(dir, keep, out = []) {
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const d of names) {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) walk(full, keep, out);
    else if (d.isFile() && keep(full)) out.push(full);
  }
  return out;
}

const isText = (f) => /\.(json|md|js)$/.test(f);
const FILES = [
  ...walk(path.join(JUGNU, 'content'), isText),
  ...walk(path.join(JUGNU, 'lib-content'), isText),
  ...walk(path.join(JUGNU, 'public', 'sa', 'batteries'), isText),
  ...walk(path.join(JUGNU, 'public', 'sa'), (f) => /[\\/]v\d+[\\/]/.test(f) && /\.json$/.test(f)),
  path.join(JUGNU, 'build-test.js'),
  path.join(JUGNU, 'docs', 'ADD_YOUR_OWN_ITEMS.md'),
  path.join(JUGNU, 'public', 'sa', 'clips.lock.json'),
  path.join(JUGNU, 'public', 'sa', 'timings.index.json'),
  ...walk(__dirname, (f) => /content-[a-z]+\.test\.js$/.test(f)),
].filter((f, i, a) => a.indexOf(f) === i).sort();

// The names are kept encoded so that this file does not itself contain them.
const decode = (s) => Buffer.from(s, 'base64').toString('utf8').split('|');
const NAMES = decode('VGFsZWVtYWJhZHxOSUVURXxSYXdhbHBpbmRpfFBFQ1RBQXxUYWJhZGxhYnxBa2FkZW1vc3xTaW5kaHxPcmVuZGF8SXNsYW1hYmFkfFB1bmphYnxCYWxvY2hpc3RhbnxTdXJ2ZXlDVE98aGVsbG9ydW1pfHRhbGVlbWFiYWQuY29t');
const WORDS = decode('U0VMRUNUfElDVHxSREY=');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Work-ticket shapes. Written in pieces so that this file passes its own check.
const TICKETS = [
  ['a tracker id', new RegExp('\\b' + 'bd' + '-[a-z0-9]{3,}', 'i')],
  ['a card id', new RegExp('\\b(?:BUG|FEAT|PROJ|RES|CARD|TASK)' + '-\\d+')],
  ['a review-round number', new RegExp('\\bround' + '[ -]?\\d+', 'i')],
  ['a decision number', new RegExp('\\bRUL' + 'ING\\s*(#|W)', 'i')],
  ['a wave id', new RegExp('\\bW' + '3\\b')],
  ['a round tag', new RegExp('\\br' + '\\d{1,2}\\b')],
  ['a ledger id', new RegExp('\\b[A-Z]' + '-\\d{1,3}\\b')],
];
const PLACES = [
  ['a path on someone\'s machine', new RegExp('/' + 'Users/|/' + 'private/|scratch' + 'pad|/' + 'home/[a-z]')],
  ['a link', new RegExp('https?:' + '//|www\\.', 'i')],
  ['a phone number', new RegExp('\\+\\d[\\d\\s-]{8,}\\d|\\b0?3\\d{2}[\\s-]?\\d{7}\\b')],
  ['an e-mail address', new RegExp('[A-Za-z0-9._-]+@[A-Za-z0-9-]+\\.[a-z]{2,}')],
];
// Keys that say where an item came from, or that belong to parts this release does not carry.
const PROVENANCE_KEY = new RegExp('^(src|source|sources|deviation|practice_note|stop_note|rule|conventions|coach_text|w' + '3|r' + '28|replaces|fielded|licence|sa_adaptation|variants)$|_src$|^rd' + 'f');

function keysOf(x, at, out) {
  if (!x || typeof x !== 'object') return out;
  if (Array.isArray(x)) { x.forEach((v) => keysOf(v, at, out)); return out; }
  for (const k of Object.keys(x)) { out.push({ key: k, at }); keysOf(x[k], at ? `${at}.${k}` : k, out); }
  return out;
}

describe('jugnu content: nothing private in the public content', () => {
  test('the check covers the content, the built files and the clip indexes', () => {
    const names = FILES.map(rel);
    expect(names).toEqual(expect.arrayContaining([
      'jugnu/content/tasks.json', 'jugnu/content/starter/reading.en.json', 'jugnu/content/starter/reading.ur.json', 'jugnu/content/starter/maths.json',
      'jugnu/content/README.md', 'jugnu/content/NOTICE.md', 'jugnu/content/clips-missing.json', 'jugnu/docs/ADD_YOUR_OWN_ITEMS.md',
      'jugnu/public/sa/batteries/sa.coach.G3.A.en.json', 'jugnu/public/sa/batteries/sa.coach.G3.A.ur.json',
      'jugnu/public/sa/clips.lock.json', 'jugnu/public/sa/timings.index.json', 'jugnu/build-test.js', 'jugnu/lib-content/build.js',
    ]));
    expect(names.filter((n) => /\/v\d+\/.*\.json$/.test(n)).length).toBeGreaterThan(50);
  });

  test.each(FILES.map((f) => [rel(f), f]))('%s', (name, file) => {
    const body = fs.readFileSync(file, 'utf8');
    const found = [];
    for (const n of NAMES) if (new RegExp(esc(n), 'i').test(body)) found.push(`a name that must not appear (${n.slice(0, 2)}…)`);
    for (const w of WORDS) if (new RegExp(`\\b${esc(w)}\\b`).test(body)) found.push(`a name that must not appear (${w.slice(0, 1)}…)`);
    for (const [what, rx] of [...TICKETS, ...PLACES]) { const m = rx.exec(body); if (m) found.push(`${what}: "${body.slice(Math.max(0, m.index - 20), m.index + 30).replace(/\s+/g, ' ')}"`); }
    expect(found).toEqual([]);
  });

  test.each(FILES.filter((f) => /\.json$/.test(f)).map((f) => [rel(f), f]))('%s has no key that says where an item came from', (name, file) => {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const all = keysOf(data, '', []);
    expect(all.filter((k) => PROVENANCE_KEY.test(k.key)).map((k) => `${k.at}.${k.key}`)).toEqual([]);
    // the page's own switch and line names (r8_layout, r7_scroll …) live only where the page reads them
    const tagged = all.filter((k) => /^r\d+_/.test(k.key) && !/^(ui|lines)$/.test(k.at));
    expect(tagged.map((k) => `${k.at}.${k.key}`)).toEqual([]);
  });

  test('the names children meet in the items are the made-up ones of this test', () => {
    const en = fs.readFileSync(path.join(JUGNU, 'content', 'starter', 'reading.en.json'), 'utf8');
    const names = [...new Set((JSON.parse(en).story.text.match(/\b[A-Z][a-z]+\b/g) || []).filter((w) => !/^(On|The|Then|She|He|Sunday)$/.test(w)))];
    expect(names.sort()).toEqual(['Ali', 'Sara']);
  });
});
