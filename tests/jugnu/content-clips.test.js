'use strict';
/**
 * Jugnu's recorded clips for the starter test: a built test file names only clips that are in the repo, every line
 * without a clip is listed for whoever records next, and the two index files the page reads match the folder.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const JUGNU = path.join(__dirname, '..', '..', 'jugnu');
const SA = path.join(JUGNU, 'public', 'sa');
const { lockOf, timingsOf, clipKey } = require('../../jugnu/lib-content/build');

const CLIP = /^sa\/(v\d+)\/(en|ur)\/([0-9a-f]{12})\.mp3$/;
const json = (rel) => JSON.parse(fs.readFileSync(path.join(JUGNU, rel), 'utf8'));
const batteries = { en: json('public/sa/batteries/sa.coach.G3.A.en.json'), ur: json('public/sa/batteries/sa.coach.G3.A.ur.json') };
const missing = json('content/clips-missing.json');

/** Every { lang, text, clip } a test file says: its lines, practice words, prompts, sums and sound-check words. */
function spoken(battery) {
  const out = [];
  const L = battery.lang;
  const line = (x, lang) => { if (x && typeof x.text === 'string') out.push({ lang: x.lang || lang, text: x.text, clip: x.audio || null }); };
  const lines = (x, lang) => (Array.isArray(x) ? x : [x]).forEach((y) => line(y, lang));
  for (const k of Object.keys(battery.lines)) line(battery.lines[k], L);
  for (const w of battery.check_words) for (const l of ['en', 'ur']) out.push({ lang: l, text: w[l], clip: (w.audio || {})[l] || null });
  for (const t of battery.tasks) {
    for (const k of Object.keys(t.script)) line(t.script[k], L);
    line(t.instruction, L);
    for (const it of [...t.items, ...t.practice]) {
      if (it.model) lines(it.model, L);
      if (it.feedback) for (const k of Object.keys(it.feedback)) lines(it.feedback[k], L);
      // a story question is asked in the story's language; a word problem in the language Jugnu speaks
      if (it.prompt) line(it.prompt, t.lang || L);
      if (typeof it.say === 'string') out.push({ lang: L, text: it.say, clip: it.prompt_audio || null });
      if (typeof it.prompt_text === 'string') out.push({ lang: t.lang, text: it.prompt_text, clip: it.prompt_audio || null });
    }
  }
  return out;
}

function clipFiles() {
  const out = [];
  for (const set of fs.readdirSync(SA).filter((d) => /^v\d+$/.test(d))) {
    for (const lang of ['en', 'ur']) {
      let names = [];
      try { names = fs.readdirSync(path.join(SA, set, lang)); } catch (_) { names = []; }
      for (const n of names) if (/\.mp3$/.test(n)) out.push(`sa/${set}/${lang}/${n}`);
    }
  }
  return out.sort();
}

describe('jugnu content: recorded clips', () => {
  const said = { en: spoken(batteries.en), ur: spoken(batteries.ur) };
  const all = [...said.en, ...said.ur];
  const named = [...new Set(all.filter((s) => s.clip).map((s) => s.clip))].sort();
  const listed = new Set(missing.missing.map((m) => `${m.lang}|${m.key}`));

  test('the test files say something, with and without clips', () => {
    expect(all.length).toBeGreaterThan(400);
    expect(named.length).toBeGreaterThan(100);
  });

  test('every clip a test file names is in the repo, or is listed as missing', () => {
    for (const c of named) {
      expect(c).toMatch(CLIP);
      const m = CLIP.exec(c);
      const there = fs.existsSync(path.join(JUGNU, 'public', c));
      expect({ clip: c, ok: there || listed.has(`${m[2]}|${m[3]}`) }).toEqual({ clip: c, ok: true });
    }
  });

  test('a test file never names a clip that is not there (the page waits for every clip it names)', () => {
    const gone = named.filter((c) => !fs.existsSync(path.join(JUGNU, 'public', c)));
    expect(gone).toEqual([]);
  });

  test('a clip is named by the words it says: sha1("<lang>|<text>"), first 12 characters', () => {
    for (const s of all.filter((x) => x.clip)) {
      const m = CLIP.exec(s.clip);
      expect({ text: s.text, key: m[3], lang: m[2] }).toEqual({ text: s.text, key: clipKey(m[2], s.text), lang: m[2] });
    }
    expect(clipKey('en', 'First, let us practise.')).toBe(crypto.createHash('sha1').update('en|First, let us practise.').digest('hex').slice(0, 12));
  });

  test('every line with no clip is listed in clips-missing.json, and nothing listed has a clip', () => {
    const without = all.filter((s) => !s.clip && typeof s.text === 'string' && s.text.length);
    // the starter test now has a clip for every line, so this list is empty; a test with new items will not be
    for (const s of without) expect({ text: s.text, listed: listed.has(`${s.lang}|${clipKey(s.lang, s.text)}`) }).toEqual({ text: s.text, listed: true });
    expect(missing.count).toBe(missing.missing.length);
    for (const m of missing.missing) {
      expect(m.key).toBe(clipKey(m.lang, m.text));
      expect(m.file).toBe(`v4/${m.lang}/${m.key}.mp3`);
      expect(Array.isArray(m.tasks)).toBe(true);
      expect(['yes', 'no']).toContain(m.needed);
      for (const set of ['v4', 'v5']) expect(fs.existsSync(path.join(SA, set, m.lang, `${m.key}.mp3`))).toBe(false);
    }
  });

  test('the listen-and-tap sounds all have their clip (that task plays recorded sounds only)', () => {
    for (const b of Object.values(batteries)) {
      const picks = b.tasks.filter((t) => t.kind === 'pick');
      expect(picks.map((t) => t.id)).toEqual(['ur.letter_pick10', 'en.letter_pick10']);
      for (const t of picks) for (const it of [...t.items, ...t.practice]) expect(fs.existsSync(path.join(JUGNU, 'public', String(it.prompt_audio)))).toBe(true);
    }
  });

  test('no clip is shipped that no line says', () => {
    const unused = clipFiles().filter((c) => !named.includes(c));
    expect(unused).toEqual([]);
  });

  test('clips.lock.json fingerprints exactly the clips and timing files in the folder', () => {
    const lock = json('public/sa/clips.lock.json');
    expect(lock).toEqual(lockOf());
    expect(lock.session).toMatch(/^sa-session-v\d+$/);
    let sw = null;
    try { sw = fs.readFileSync(path.join(SA, 'sw.js'), 'utf8'); } catch (_) { sw = null; }
    if (sw) expect(sw).toContain(`var SESSION = '${lock.session}';`);
    for (const c of named) expect(Object.keys(lock.files)).toContain(`dashboard/${c}`);
    for (const [name, sha] of Object.entries(lock.files)) {
      expect(name).toMatch(/^dashboard\/sa\/v\d+\//);
      expect(sha).toBe(crypto.createHash('sha1').update(fs.readFileSync(path.join(JUGNU, 'public', name.slice('dashboard/'.length)))).digest('hex'));
    }
  });

  test('timings.index.json lists exactly the word-timing files beside the clips', () => {
    const index = json('public/sa/timings.index.json');
    expect(index).toEqual(timingsOf());
    for (const lang of ['ur', 'en']) {
      for (const key of index[lang]) {
        expect(fs.existsSync(path.join(SA, 'v4', lang, `${key}.mp3`))).toBe(true);
        const t = JSON.parse(fs.readFileSync(path.join(SA, 'v4', lang, `${key}.json`), 'utf8'));
        expect(Array.isArray(t.words)).toBe(true);
      }
    }
    expect(index.en.length + index.ur.length).toBeGreaterThan(50);
  });

  test('the clips stay small enough to ship in the repo (under 8 MB)', () => {
    const bytes = Object.keys(lockOf().files).reduce((n, name) => n + fs.statSync(path.join(JUGNU, 'public', name.slice('dashboard/'.length))).size, 0);
    expect(bytes).toBeLessThan(8 * 1024 * 1024);
  });
});
