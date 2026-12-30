'use strict';

/**
 * Jugnu's folder is new to this repository, and most of the repo's own guards look only at bot/ and dashboard/.
 * This file applies the same promises to jugnu/ and tests/jugnu/:
 *   - nothing from the private history it was ported from (ticket ids, internal names, phone numbers, our own URLs);
 *   - it runs with Node alone (no npm package is required);
 *   - every setting it reads is written down in .env.template;
 *   - children's data can never be committed, and the folder stays small enough to clone quickly.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { builtinModules } = require('module');

const ROOT = path.join(__dirname, '..', '..');
const JUGNU = path.join(ROOT, 'jugnu');
const TEXT = new Set(['.js', '.cjs', '.mjs', '.json', '.md', '.html', '.css', '.txt', '.yml', '.yaml', '.svg', '.sh']);
const SKIP = new Set(['node_modules', 'data', '.git']);
const SELF = path.join('tests', 'jugnu', 'hygiene.test.js');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

const rel = (f) => path.relative(ROOT, f);
const all = [...walk(JUGNU), ...walk(path.join(ROOT, 'tests', 'jugnu'))];
const texts = all.filter((f) => TEXT.has(path.extname(f).toLowerCase()) && rel(f) !== SELF);
const read = (f) => fs.readFileSync(f, 'utf8');

/** Every line of every text file that matches, as "file:line: match". */
function hits(re, files = texts, keep = () => true) {
  const out = [];
  for (const f of files) {
    read(f).split('\n').forEach((line, i) => {
      const m = re.exec(line);
      if (m && keep(line, f)) out.push(`${rel(f)}:${i + 1}: ${m[0]}`);
    });
  }
  return out;
}

describe('nothing from the private history', () => {
  test('no internal ticket ids, of any shape', () => {
    // numeric and letter-and-digit ids, with or without a dotted child number
    const ref = /\b(?:bd-[a-z0-9]+(?:\.\d+)*|(?:BUG|FEAT|PROJ|TASK|OPS|RES)-\d+|plt-[a-z0-9]+|etv-[a-z0-9]+|[Bb][Uu][Gg]\s*#\d+)\b/;
    expect(hits(ref)).toEqual([]);
  });

  test('no names of organisations, programmes, places or people from where it was built', () => {
    const names = ['Talee' + 'mabad', 'Talee' + 'mHub', 'NIE' + 'TE', 'Rawal' + 'pindi', 'PEC' + 'TAA', 'Tabad' + 'lab', 'Akade' + 'mos', 'Silver' + 'leaf', 'Islam' + 'abad', 'Sih' + 'ala'];
    const re = new RegExp(`\\b(?:${names.join('|')})\\b`, 'i');
    expect(hits(re)).toEqual([]);
    // the organisation's name appears only inside the address of this repository
    const org = new RegExp('Oren' + 'da', 'i');
    expect(hits(org, texts, (line) => !/github\.com\/Orenda-Project\/rumi-platform/.test(line))).toEqual([]);
  });

  test('no phone numbers, no addresses of our own sites, no paths from a developer\'s computer', () => {
    expect(hits(/(?:\+|00)(?:92|255|967|970)[\s-]?\d{2,3}[\s-]?\d{6,8}|\b03\d{2}[\s-]?\d{7}\b/)).toEqual([]);
    expect(hits(new RegExp('hello' + 'rumi\\.ai|talee' + 'mabad\\.com', 'i'))).toEqual([]);
    expect(hits(/\/Users\/[A-Za-z]|\/home\/[a-z]+\/|[A-Z]:\\Users\\/)).toEqual([]);
    expect(hits(/\b[a-z]{20}\.supabase\.co\b|railway\.app/)).toEqual([]);
  });

  test('nothing that looks like a key', () => {
    expect(hits(/\bsk-or-v1-[a-f0-9]{16,}|\bsk-[A-Za-z0-9]{24,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY/)).toEqual([]);
  });
});

describe('it runs with Node alone', () => {
  const server = walk(JUGNU).filter((f) => /\.js$/.test(f) && !rel(f).startsWith(path.join('jugnu', 'public')));
  // An ffmpeg package is used only if someone has installed one; each is inside a try/catch.
  const OPTIONAL = new Set(['@ffmpeg-installer/ffmpeg', 'ffmpeg-static']);

  test('server-side files require only Node\'s own modules and each other', () => {
    const outside = [];
    for (const f of server) {
      const src = read(f);
      const re = /\brequire\(\s*(['"`])([^'"`]+)\1\s*\)/g;
      let m;
      while ((m = re.exec(src))) {
        const name = m[2];
        if (name.startsWith('.') || name.startsWith('node:') || builtinModules.includes(name) || OPTIONAL.has(name)) continue;
        outside.push(`${rel(f)}: ${name}`);
      }
    }
    expect(outside).toEqual([]);
  });

  test('every JavaScript file parses', () => {
    const broken = [];
    for (const f of walk(JUGNU).filter((x) => /\.js$/.test(x))) {
      try { new vm.Script(read(f).replace(/^#!.*\n/, '\n'), { filename: f }); } catch (e) { broken.push(`${rel(f)}: ${e.message}`); }
    }
    expect(broken).toEqual([]);
  });

  test('the pages load nothing from another site', () => {
    const pages = walk(path.join(JUGNU, 'public')).filter((f) => /\.(html|css)$/.test(f));
    const loads = /(?:src|href)\s*=\s*["']https?:\/\/|url\(\s*["']?https?:\/\/|@import\s+["']https?:\/\//i;
    // a plain link a person may click is fine; a file the page fetches by itself is not
    const fetched = hits(loads, pages, (line) => !/<a\s[^>]*href=/i.test(line));
    expect(fetched).toEqual([]);
  });
});

describe('settings are written down', () => {
  test('every setting Jugnu reads from the environment is in .env.template', () => {
    const template = read(path.join(ROOT, '.env.template'));
    const names = new Set();
    for (const f of walk(JUGNU).filter((x) => /\.js$/.test(x) && !rel(x).startsWith(path.join('jugnu', 'public')))) {
      const src = read(f);
      let m;
      const direct = /\b(?:process\.env|env)\.([A-Z][A-Z0-9_]{2,})\b/g;
      while ((m = direct.exec(src))) names.add(m[1]);
      const keyed = /\benv\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]/g;
      while ((m = keyed.exec(src))) names.add(m[1]);
    }
    // the library reads its settings through one table, which lists every name
    for (const n of require('../../jugnu/lib/env').NAMES) names.add(n);
    expect(names.size).toBeGreaterThan(30);
    // set by the system or by a test runner, not by a person
    ['CI', 'PATH', 'PATHEXT', 'HOME', 'NODE_ENV'].forEach((n) => names.delete(n));
    const missing = [...names].filter((n) => !new RegExp(`^#?\\s*${n}=`, 'm').test(template)).sort();
    expect(missing).toEqual([]);
  });
});

describe('children\'s data and size', () => {
  test('the folder that holds tests and recordings is ignored by git', () => {
    expect(read(path.join(ROOT, '.gitignore'))).toMatch(/^jugnu\/data\/$/m);
  });

  test('the only audio in the folder is Jugnu\'s own voice clips', () => {
    const audio = walk(JUGNU).filter((f) => /\.(mp3|m4a|ogg|webm|wav|mp4)$/i.test(f));
    const stray = audio.filter((f) => !/^jugnu\/public\/sa\/v\d+\/(en|ur)\/[a-f0-9]{12}\.mp3$/.test(rel(f).split(path.sep).join('/')));
    expect(stray.map(rel)).toEqual([]);
  });

  test('it stays small: under 12 MB in all, no file over 1.5 MB', () => {
    const files = walk(JUGNU);
    const sizes = files.map((f) => [rel(f), fs.statSync(f).size]);
    expect(sizes.filter(([, n]) => n > 1.5 * 1024 * 1024).map(([f]) => f)).toEqual([]);
    expect(sizes.reduce((a, [, n]) => a + n, 0)).toBeLessThan(12 * 1024 * 1024);
  });
});
