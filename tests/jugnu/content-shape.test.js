'use strict';
/**
 * The shape of the starter test: the blocks a coach can pick, the two language files side by side, which script each
 * part is written in, and the editable source files the test is built from.
 */
const fs = require('fs');
const path = require('path');

const JUGNU = path.join(__dirname, '..', '..', 'jugnu');
const text = (rel) => fs.readFileSync(path.join(JUGNU, rel), 'utf8');
const json = (rel) => JSON.parse(text(rel));

// the names the child's page accepts for a test file (public/sa/sa-page.js)
const FORM = /^sa\.(coach|game)\.[A-Za-z0-9]+(\.[A-Za-z0-9]+)?\.(en|ur)$/;
const ARABIC = /[\u0600-\u06FF]/;
const FILES = { en: 'public/sa/batteries/sa.coach.G3.A.en.json', ur: 'public/sa/batteries/sa.coach.G3.A.ur.json' };
const batteries = { en: json(FILES.en), ur: json(FILES.ur) };
const spec = json('content/tasks.json');

describe('jugnu content: the built test files', () => {
  test.each(Object.entries(FILES))('the %s file has a name the page accepts, and says who it is', (lang, rel) => {
    const name = path.basename(rel, '.json');
    expect(name).toMatch(FORM);
    expect(fs.readFileSync(path.join(JUGNU, 'public', 'sa', 'sa-page.js'), 'utf8')).toContain(String(FORM).slice(1, -1));
    const b = batteries[lang];
    expect(b.battery_id).toBe(name);
    expect(b.form).toBe('coach.G3.A');
    expect(b.lang).toBe(lang);
    expect(b.about).toMatch(/not piloted/i);
    expect(b.about).toMatch(/Urdu items were drafted with AI assistance/);
  });

  test.each(Object.keys(FILES))('%s: every block lists only tasks that exist, and each task sits in one block', (lang) => {
    const b = batteries[lang];
    const ids = b.tasks.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(b.blocks)).toEqual(['B1', 'B2', 'B4', 'B5']);
    const inBlocks = [];
    for (const [name, list] of Object.entries(b.blocks)) {
      expect(list.length).toBeGreaterThan(0);
      for (const id of list) expect({ block: name, task: id, exists: ids.includes(id) }).toEqual({ block: name, task: id, exists: true });
      inBlocks.push(...list);
      expect(b.block_names[name].en).toMatch(/[A-Za-z]/);
      expect(b.block_names[name].en).not.toMatch(ARABIC);
      expect(b.block_names[name].ur).toMatch(ARABIC);
    }
    expect(inBlocks.slice().sort()).toEqual(ids.slice().sort());
    expect(b.full).toEqual(ids);
    // a block keeps to one subject, and the whole test runs Urdu, then English, then maths
    expect(b.blocks.B1.every((id) => id.startsWith('ur.'))).toBe(true);
    expect(b.blocks.B2.every((id) => id.startsWith('en.'))).toBe(true);
    expect([...b.blocks.B4, ...b.blocks.B5].every((id) => id.startsWith('ma.'))).toBe(true);
    expect(ids.map((id) => id.slice(0, 2)).filter((p, i, a) => p !== a[i - 1])).toEqual(['ur', 'en', 'ma']);
  });

  test('a task that waits on another names one that is there and comes before it', () => {
    for (const b of Object.values(batteries)) {
      const ids = b.tasks.map((t) => t.id);
      for (const t of b.tasks) if (t.depends_on) expect(ids.indexOf(t.depends_on.task)).toBeGreaterThanOrEqual(0);
      for (const t of b.tasks) if (t.depends_on) expect(ids.indexOf(t.depends_on.task)).toBeLessThan(ids.indexOf(t.id));
    }
  });

  test('the two files are the same test: same tasks, same items, same switches (the page can change language mid-test)', () => {
    const shape = (b) => b.tasks.map((t) => [t.id, t.kind, t.response, t.time_limit_s, JSON.stringify(t.stop), t.items.map((i) => i.id).join(','), t.practice.map((i) => i.id).join(',')]);
    expect(shape(batteries.en)).toEqual(shape(batteries.ur));
    expect(batteries.en.ui).toEqual(batteries.ur.ui);
    expect(batteries.en.ui.r8_lang_switch).toBe(true);
    const shown = (b) => b.tasks.map((t) => t.items.map((i) => [i.show, i.target, i.options, i.shown]));
    expect(shown(batteries.en)).toEqual(shown(batteries.ur));
  });

  test('no item id comes twice, and no word or number list repeats an item', () => {
    for (const b of Object.values(batteries)) {
      const ids = b.tasks.flatMap((t) => [...t.items, ...t.practice].map((i) => i.id));
      expect(new Set(ids).size).toBe(ids.length);
      for (const t of b.tasks.filter((x) => /familiar_word|number_identification|addition|subtraction/.test(x.subtask))) {
        const shows = t.items.map((i) => String(i.show != null ? i.show : i.shown));
        expect({ task: t.id, repeats: shows.length - new Set(shows).size }).toEqual({ task: t.id, repeats: 0 });
      }
    }
  });

  test('Urdu parts are in Urdu script, right to left; English parts have none of it', () => {
    for (const b of Object.values(batteries)) {
      for (const t of b.tasks) {
        const shows = [...t.items, ...t.practice].flatMap((i) => [i.show, i.target, ...(i.options || []), i.prompt && i.prompt.text]).filter((x) => typeof x === 'string');
        if (t.lang === 'ur') {
          expect(shows.length).toBeGreaterThan(0);
          for (const s of shows) expect({ task: t.id, s, urdu: ARABIC.test(s) }).toEqual({ task: t.id, s, urdu: true });
          if (t.direction || t.passage) expect(t.direction || t.passage.direction).toBe('rtl');
        } else if (t.lang === 'en') {
          for (const s of shows) expect({ task: t.id, s, urdu: ARABIC.test(s) }).toEqual({ task: t.id, s, urdu: false });
          if (t.direction || t.passage) expect(t.direction || t.passage.direction).toBe('ltr');
        }
        if (t.passage) expect(ARABIC.test(t.passage.text)).toBe(t.lang === 'ur');
      }
    }
  });

  test('Jugnu speaks Urdu in the .ur file and English in the .en file', () => {
    for (const [k, l] of Object.entries(batteries.ur.lines)) expect({ line: k, urdu: ARABIC.test(l.text) }).toEqual({ line: k, urdu: true });
    for (const [k, l] of Object.entries(batteries.en.lines)) expect({ line: k, urdu: ARABIC.test(l.text) }).toEqual({ line: k, urdu: false });
    for (const t of batteries.ur.tasks) expect({ task: t.id, urdu: ARABIC.test(t.instruction.text) }).toEqual({ task: t.id, urdu: true });
    for (const t of batteries.en.tasks.filter((x) => x.lang !== 'ur')) expect({ task: t.id, urdu: ARABIC.test(t.instruction.text) }).toEqual({ task: t.id, urdu: false });
    // numbers on the screen are 0-9 in both files; only the words Jugnu SAYS use Urdu digits
    for (const t of batteries.ur.tasks.filter((x) => x.lang === null)) {
      for (const i of [...t.items, ...t.practice]) for (const v of [i.show, i.shown, i.target, ...(i.options || [])]) expect(String(JSON.stringify(v))).not.toMatch(/[۰-۹]/);
    }
  });

  test('the switches for parts this test does not have are off, and a phone with no offline copy can still play the clips', () => {
    for (const b of Object.values(batteries)) {
      for (const off of ['rdf_manual', 'coach_last_word', 'r9_skip_instructions', 't_sound_ta', 'r28_mcq']) expect(b.ui[off]).toBeUndefined();
      expect(b.ui.voice_stream).toBe(true);
      expect(b.ui.r28_letter_pick).toBe(true);
      expect(b.tasks.some((t) => t.kind === 'mcq')).toBe(false);
      expect(b.tasks.some((t) => t.option_images || /vocab|listen/.test(t.subtask))).toBe(false);
      for (const k of Object.keys(b)) expect(k).not.toMatch(/^rdf/);
    }
  });
});

describe('jugnu content: the editable source', () => {
  test('the task list and the item files are there, with a note that the test is not piloted', () => {
    expect(spec.about.join(' ')).toMatch(/NOT been piloted/);
    expect(spec.items_folder).toBe('starter');
    for (const f of ['reading.en.json', 'reading.ur.json', 'maths.json']) expect(json(`content/starter/${f}`).about.join(' ')).toMatch(/not piloted/i);
    expect(text('content/README.md')).toMatch(/NOT been piloted or equated/);
    expect(text('content/NOTICE.md')).toMatch(/Apache/);
    expect(text('docs/ADD_YOUR_OWN_ITEMS.md')).toMatch(/node jugnu\/build-test\.js/);
  });

  test('every task says where its items come from, how it is marked and what Jugnu says', () => {
    for (const t of spec.tasks) {
      expect(t.items_from).toMatch(/^(reading\.(en|ur)|maths)\.json > [a-z_0-9]+( > [a-z_]+)?$/);
      expect(t.marking).toMatch(/phone|AI/);
      expect(t.script.intro.en).toMatch(/[A-Za-z]/);
      expect(t.script.intro.ur).toMatch(ARABIC);
      expect(typeof t.child_does).toBe('string');
    }
  });

  test('the Urdu items are in Urdu script and marked for a native reader\'s review; the English items have no Urdu script', () => {
    const ur = text('content/starter/reading.ur.json');
    const en = text('content/starter/reading.en.json');
    expect(ur).toMatch(ARABIC);
    expect(en).not.toMatch(ARABIC);
    expect(json('content/starter/reading.ur.json').needs_native_review).toBe(true);
    expect(ur).toMatch(/drafted with AI assistance/);
    expect(ur).toMatch(/native Urdu reader/);
    expect(text('content/README.md')).toMatch(/drafted with AI assistance/);
    // the maths file holds Urdu too (the word problems), so it carries the note as well
    expect(text('content/starter/maths.json')).toMatch(ARABIC);
    expect(json('content/starter/maths.json').about.join(' ')).toMatch(/drafted with AI assistance/);
  });

  test('the design holds: 100 letters in rows of 10, 50 words, a short story with 4 to 6 questions, 20 sums per level-1 list', () => {
    for (const l of ['en', 'ur']) {
      const r = json(`content/starter/reading.${l}.json`);
      expect(r.letters.rows.length).toBe(10);
      for (const row of r.letters.rows) expect(row.trim().split(/\s+/).length).toBe(10);
      const words = r.words.rows.join(' ').trim().split(/\s+/);
      expect(words.length).toBe(50);
      expect(new Set(words).size).toBe(50);
      const n = r.story.text.trim().split(/\s+/).length;
      expect(n).toBeGreaterThanOrEqual(45);
      expect(n).toBeLessThanOrEqual(70);
      expect(r.story.questions.length).toBeGreaterThanOrEqual(4);
      expect(r.story.questions.length).toBeLessThanOrEqual(6);
    }
    const m = json('content/starter/maths.json');
    expect(m.add_level1.items.length).toBe(20);
    expect(m.sub_level1.items.length).toBe(20);
    expect(m.bigger.items.length).toBe(10);
    expect(m.missing.items.length).toBe(10);
    expect(m.word_problems.items.length).toBeGreaterThanOrEqual(2);
    expect(m.word_problems.items.length).toBeLessThanOrEqual(3);
  });
});
