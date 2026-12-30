'use strict';

/**
 * The demo page runs a short cut of whatever test file is loaded: one read-aloud task, one tap task and one typing
 * task, each cut to a few items, so that a visitor sees every way a child answers in about two minutes. The tasks are
 * chosen by kind, never by id, so the demo keeps working when someone replaces the starter test with their own.
 *
 * Every item in this file is made up for the test.
 */

const path = require('path');

const core = require('../../jugnu/public/sa/sa-core.js');
const { pickDemo, clipsOf, CAPS, LINES_NOT_IN_DEMO } = require('../../jugnu/public/demo/demo-pick.js');

const PUBLIC = path.join(__dirname, '..', '..', 'jugnu', 'public');

const say = (key) => ({ text: `line ${key}`, audio: `sa/v9/en/${key}.mp3` });
const script = (id) => ({ intro: say(`${id}-intro`), begin: say(`${id}-begin`), after: say(`${id}-after`) });

/** A made-up test file in the shape the builder writes: ids here mean nothing to the demo. */
function madeUpTest() {
  const cells = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  const cellItems = (id, prefix, n) => cells(prefix, n).map((c, i) => ({ id: `${id}.${i + 1}`, show: c, target: c, answer: c }));
  return {
    battery_id: 'made.up.test',
    lang: 'en',
    grades: [2],
    blocks: { P1: ['zz.story', 'zz.story_q', 'zz.word_cards'], P2: ['qq.shapes', 'qq.sounds'], P3: ['nn.take_away', 'nn.spell'] },
    block_names: { P1: { en: 'Part one' } },
    full: ['zz.story'],
    ui: { one_at_a_time: true, cell_next_only: true },
    check_words: [{ pic: '🌙', en: 'moon', ur: 'چاند', audio: { en: 'sa/v9/en/moon.mp3', ur: 'sa/v9/ur/moon.mp3' } }, { pic: '🌳', en: 'tree', ur: 'درخت', audio: { en: 'sa/v9/en/tree.mp3', ur: 'sa/v9/ur/tree.mp3' } }],
    lines: {
      welcome: say('welcome'),
      audio_check: say('audio-check'),
      give_coach: say('give-coach'),
      mic_check: say('mic-check'),
      mercy: say('mercy'),
      keypad_warmup: say('keypad-warmup'),
      section_maths: say('section-maths'),
    },
    tasks: [
      // a story read aloud: recorded, but not a grid of cells
      { id: 'zz.story', kind: 'passage', response: 'record', lang: 'en', time_limit_s: 60, passage: { text: 'Bim has a tin. Bim taps the tin.' }, items: [{ id: 'zz.story.w1', target: 'Bim', line: 1 }], script: script('story') },
      // spoken answers to questions
      { id: 'zz.story_q', kind: 'questions', response: 'oral', lang: 'en', items: [{ id: 'zz.story_q.1', prompt: say('story-q1') }], script: script('story-q') },
      // read-aloud cells in the other language come first in the file …
      { id: 'yy.word_cards', kind: 'grid', response: 'record', present: 'one_at_a_time', lang: 'ur', time_limit_s: 60, direction: 'rtl', grid: cells('و', 40), items: cellItems('yy.word_cards', 'و', 40), practice: [{ id: 'yy.word_cards.p1', role: 'example', show: 'م', target: 'م', model: [say('yy-model')] }], script: script('yy-cards') },
      // … and the same kind in English after it
      { id: 'zz.word_cards', kind: 'grid', response: 'record', present: 'one_at_a_time', lang: 'en', time_limit_s: 60, grid: cells('w', 40), items: cellItems('zz.word_cards', 'w', 40), practice: [{ id: 'zz.word_cards.p1', role: 'example', show: 'w0', target: 'w0', model: [say('zz-model')] }], stop: {}, script: script('zz-cards') },
      // a tap task where every item needs its own sound
      { id: 'qq.sounds', kind: 'pick', response: 'tap', lang: 'en', items: Array.from({ length: 8 }, (_, i) => ({ id: `qq.sounds.${i + 1}`, target: 'a', options: ['a', 'b', 'c'], prompt_audio: `sa/v9/en/sound-${i + 1}.mp3` })), practice: [], script: script('sounds') },
      // a tap task that works with the sound off
      { id: 'qq.shapes', kind: 'choice', response: 'tap', lang: null, time_limit_s: null, next_at_s: 15, stop: { consecutive_errors: 4 }, items: Array.from({ length: 9 }, (_, i) => ({ id: `qq.shapes.${i + 1}`, target: i + 2, options: [i + 1, i + 2] })), practice: [{ id: 'qq.shapes.p1', target: 2, options: [1, 2] }, { id: 'qq.shapes.p2', target: 3, options: [3, 1] }, { id: 'qq.shapes.p3', target: 5, options: [4, 5] }], script: script('shapes') },
      // a typed word
      { id: 'nn.spell', kind: 'keyboard', response: 'keyboard', lang: 'en', items: [{ id: 'nn.spell.1', target: 'bim', say: 'bim' }], script: script('spell') },
      // a typed number that waits on another task
      { id: 'nn.take_away_hard', kind: 'keypad', response: 'keypad', lang: null, depends_on: { task: 'nn.take_away', skip_if_zero: true }, items: [{ id: 'nn.take_away_hard.1', shown: '12 - 3 =', target: 9 }], script: script('take-away-hard') },
      // a typed number, timed
      { id: 'nn.take_away', kind: 'keypad', response: 'keypad', lang: null, time_limit_s: 60, say_on: 'replay', items: Array.from({ length: 12 }, (_, i) => ({ id: `nn.take_away.${i + 1}`, shown: `${i + 3} - 1 =`, target: i + 2 })), practice: [{ id: 'nn.take_away.p1', shown: '2 - 1 =', target: 1 }], script: script('take-away') },
    ],
  };
}

describe('pickDemo: which tasks the demo runs', () => {
  test('one read-aloud task, one tap task and one typing task, in that order', () => {
    const r = pickDemo(madeUpTest(), { lang: 'en', core });
    expect(r.order).toEqual(['zz.word_cards', 'qq.shapes', 'nn.take_away']);
    expect(r.roles).toEqual({ 'zz.word_cards': 'read', 'qq.shapes': 'tap', 'nn.take_away': 'type' });
    expect(r.battery.tasks.map((t) => t.id)).toEqual(r.order);
    expect(r.picked.read).toMatchObject({ id: 'zz.word_cards', role: 'read', mode: 'record', one_at_a_time: true });
    expect(r.picked.tap).toMatchObject({ id: 'qq.shapes', role: 'tap', mode: 'tap' });
    expect(r.picked.type).toMatchObject({ id: 'nn.take_away', role: 'type', mode: 'keypad' });
  });

  test('the read-aloud task follows the language Jugnu speaks', () => {
    expect(pickDemo(madeUpTest(), { lang: 'ur', core }).picked.read.id).toBe('yy.word_cards');
    expect(pickDemo(madeUpTest(), { lang: 'en', core }).picked.read.id).toBe('zz.word_cards');
  });

  test('a story or a spoken-answer task is never taken for the read-aloud grid', () => {
    const t = madeUpTest();
    t.tasks = t.tasks.filter((x) => !/word_cards/.test(x.id));
    const r = pickDemo(t, { lang: 'en', core });
    expect(r.picked.read).toBeNull();
    expect(r.order).toEqual(['qq.shapes', 'nn.take_away']);
  });

  test('a tap task that needs a sound for every item is used only when there is no other', () => {
    const t = madeUpTest();
    expect(pickDemo(t, { lang: 'en', core }).picked.tap.id).toBe('qq.shapes');
    t.tasks = t.tasks.filter((x) => x.id !== 'qq.shapes');
    expect(pickDemo(t, { lang: 'en', core }).picked.tap.id).toBe('qq.sounds');
  });

  test('a number pad before a letter keyboard, and a task that stands on its own first', () => {
    const t = madeUpTest();
    expect(pickDemo(t, { lang: 'en', core }).picked.type.id).toBe('nn.take_away');
    t.tasks = t.tasks.filter((x) => x.id !== 'nn.take_away');
    expect(pickDemo(t, { lang: 'en', core }).picked.type.id).toBe('nn.take_away_hard');
    t.tasks = t.tasks.filter((x) => x.id !== 'nn.take_away_hard');
    expect(pickDemo(t, { lang: 'en', core }).picked.type).toMatchObject({ id: 'nn.spell', mode: 'keyboard' });
  });

  test('the choice does not depend on the ids: the same test with every id renamed gives the same kinds', () => {
    const t = madeUpTest();
    const text = JSON.stringify(t).replace(/zz\./g, 'alpha.').replace(/qq\./g, 'beta.').replace(/nn\./g, 'gamma.').replace(/yy\./g, 'delta.');
    const r = pickDemo(JSON.parse(text), { lang: 'en', core });
    expect(r.order).toEqual(['alpha.word_cards', 'beta.shapes', 'gamma.take_away']);
  });

  test('without the runner it reads each task\'s own "response"', () => {
    expect(pickDemo(madeUpTest(), { lang: 'en' }).order).toEqual(['zz.word_cards', 'qq.shapes', 'nn.take_away']);
  });

  test('a test with none of the three kinds still gives something to run', () => {
    const t = madeUpTest();
    t.tasks = t.tasks.filter((x) => x.id === 'zz.story' || x.id === 'zz.story_q');
    const r = pickDemo(t, { lang: 'en', core });
    expect(r.order).toEqual(['zz.story', 'zz.story_q']);
    expect(r.roles).toEqual({ 'zz.story': 'other', 'zz.story_q': 'other' });
    expect(r.picked).toEqual({ read: null, tap: null, type: null });
  });

  test('an empty or broken test file gives an empty demo, not an error', () => {
    expect(pickDemo({}, { core }).order).toEqual([]);
    expect(pickDemo(null, { core }).order).toEqual([]);
  });
});

describe('pickDemo: how the tasks are cut short', () => {
  const r = pickDemo(madeUpTest(), { lang: 'en', core });
  const byId = Object.fromEntries(r.battery.tasks.map((t) => [t.id, t]));

  test('the caps are the ones the notes quote', () => {
    expect(CAPS).toMatchObject({ read: 20, tap: 5, type: 3, practice: 2, clock_s: 20 });
  });

  test('20 read-aloud cells, 5 taps, 3 sums', () => {
    expect(byId['zz.word_cards'].grid).toHaveLength(20);
    expect(byId['zz.word_cards'].items).toHaveLength(20);
    expect(byId['zz.word_cards'].grid[19]).toBe('w20');
    expect(byId['qq.shapes'].items).toHaveLength(5);
    expect(byId['nn.take_away'].items).toHaveLength(3);
    // the first items, in the test file's own order
    expect(byId['nn.take_away'].items.map((i) => i.id)).toEqual(['nn.take_away.1', 'nn.take_away.2', 'nn.take_away.3']);
  });

  test('a 60-second clock becomes 20 seconds; a task with no clock stays without one', () => {
    expect(byId['zz.word_cards'].time_limit_s).toBe(20);
    expect(byId['nn.take_away'].time_limit_s).toBe(20);
    expect(byId['qq.shapes'].time_limit_s).toBeNull();
  });

  test('at most two practice items', () => {
    expect(byId['qq.shapes'].practice).toHaveLength(2);
    expect(byId['zz.word_cards'].practice).toHaveLength(1);
  });

  test('what was cut is reported for the notes', () => {
    expect(r.picked.read).toMatchObject({ items: 20, full_items: 40, clock_s: 20, full_clock_s: 60, practice: 1, practice_modelled: true });
    expect(r.picked.read.cells).toHaveLength(20);
    expect(r.picked.tap).toMatchObject({ items: 5, full_items: 9, clock_s: null, full_clock_s: null, stop: { consecutive_errors: 4 } });
    expect(r.picked.type).toMatchObject({ items: 3, full_items: 12, clock_s: 20, full_clock_s: 60 });
  });

  test('a task that waited on another one no longer waits: that task is not in the demo', () => {
    const t = madeUpTest();
    t.tasks = t.tasks.filter((x) => x.id !== 'nn.take_away');
    const cut = pickDemo(t, { lang: 'en', core }).battery.tasks.find((x) => x.id === 'nn.take_away_hard');
    expect(cut.depends_on).toBeUndefined();
  });

  test('the test file given in is not changed', () => {
    const t = madeUpTest();
    const before = JSON.stringify(t);
    pickDemo(t, { lang: 'en', core });
    expect(JSON.stringify(t)).toBe(before);
  });

  test('the runner accepts the cut test and runs its three tasks', () => {
    expect(core.validate(r.battery)).toBe(true);
    const runner = core.createRunner({ battery: r.battery, now: () => 0 });
    expect(runner.view().tasks).toBe(3);
    expect(r.battery.blocks).toBeUndefined();
    expect(r.battery.full).toBeUndefined();
    expect(r.battery.battery_id).toBe('made.up.test#demo');
  });
});

describe('the lines and clips the demo can play', () => {
  const r = pickDemo(madeUpTest(), { lang: 'en', core });

  test('lines of parts the demo never runs are left out, each with its reason', () => {
    expect(Object.keys(r.battery.lines).sort()).toEqual(['audio_check', 'give_coach', 'welcome']);
    for (const why of Object.values(LINES_NOT_IN_DEMO)) expect(why.length).toBeGreaterThan(10);
  });

  test('clipsOf lists the clips of the chosen tasks, the kept lines and the sound-check words, and no others', () => {
    const clips = clipsOf(r.battery);
    expect(clips).toEqual(expect.arrayContaining([
      'sa/v9/en/welcome.mp3', 'sa/v9/en/audio-check.mp3', 'sa/v9/en/give-coach.mp3',
      'sa/v9/en/moon.mp3', 'sa/v9/ur/moon.mp3', 'sa/v9/en/tree.mp3',
      'sa/v9/en/zz-cards-intro.mp3', 'sa/v9/en/zz-model.mp3', 'sa/v9/en/shapes-intro.mp3', 'sa/v9/en/take-away-after.mp3',
    ]));
    // not chosen, or left out
    for (const no of ['story-intro', 'story-q1', 'sound-1', 'spell-intro', 'yy-model', 'mic-check', 'mercy', 'keypad-warmup', 'section-maths']) {
      expect(clips).not.toContain(`sa/v9/en/${no}.mp3`);
    }
    expect(clips).toEqual([...new Set(clips)].sort());
  });

  test('clipsOf never returns an address outside the site or a path that climbs out of its folder', () => {
    const clips = clipsOf({ a: 'https://example.org/x.mp3', b: '//example.org/y.mp3', c: '../../z.mp3', d: 'sa/v9/en/ok.mp3', e: ['sa/v9/en/ok.mp3'] });
    expect(clips).toEqual(['sa/v9/en/ok.mp3']);
  });
});

describe('the starter test that ships with Jugnu', () => {
  const fs = require('fs');
  const file = (lang) => path.join(PUBLIC, 'sa', 'batteries', `sa.coach.G3.A.${lang}.json`);
  const langs = ['en', 'ur'].filter((l) => fs.existsSync(file(l)));

  // With no starter test on disk (a checkout that has not built it yet) there is nothing to check here.
  const each = langs.length ? test.each(langs) : test.skip.each(['en']);
  each('%s: gives all three kinds, and the runner accepts the cut', (lang) => {
    const r = pickDemo(JSON.parse(fs.readFileSync(file(lang), 'utf8')), { lang, core });
    expect(r.picked.read).not.toBeNull();
    expect(r.picked.tap).not.toBeNull();
    expect(r.picked.type).not.toBeNull();
    expect(r.picked.read.items).toBeLessThanOrEqual(CAPS.read);
    expect(r.picked.tap.items).toBeLessThanOrEqual(CAPS.tap);
    expect(r.picked.type.items).toBeLessThanOrEqual(CAPS.type);
    expect(core.validate(r.battery)).toBe(true);
    for (const t of r.battery.tasks) if (t.time_limit_s) expect(t.time_limit_s).toBeLessThanOrEqual(CAPS.clock_s);
    // every clip the cut names is in the repo
    for (const clip of clipsOf(r.battery)) expect(fs.existsSync(path.join(PUBLIC, clip))).toBe(true);
  });
});
