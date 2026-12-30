'use strict';

/**
 * The notes beside the demo's phone: one for each step a visitor passes, each with two short parts ("What is
 * happening" and "How it works"). These tests hold the notes to their shape: every step has one, every note has both
 * parts whatever test file is loaded, the words stay plain, and the facts quoted about marking are the published ones.
 */

const core = require('../../jugnu/public/sa/sa-core.js');
const { pickDemo, CAPS } = require('../../jugnu/public/demo/demo-pick.js');
const notes = require('../../jugnu/public/demo/demo-notes.js');

/** A made-up test with one task of each kind the demo shows. Every item is invented here. */
function madeUpTest() {
  return {
    battery_id: 'made.up.notes',
    tasks: [
      { id: 'aa.cards', kind: 'grid', response: 'record', present: 'one_at_a_time', lang: 'en', time_limit_s: 60, grid: Array.from({ length: 30 }, (_, i) => `k${i}`), items: Array.from({ length: 30 }, (_, i) => ({ id: `aa.cards.${i}`, show: `k${i}`, target: `k${i}` })), practice: [{ id: 'aa.cards.p', role: 'example', show: 'k', target: 'k', model: [{ text: 'k' }] }], title: { en: 'Made-up cards' } },
      { id: 'bb.bigger', kind: 'choice', response: 'tap', stop: { consecutive_errors: 4 }, items: Array.from({ length: 8 }, (_, i) => ({ id: `bb.bigger.${i}`, target: i + 2, options: [i + 1, i + 2] })), practice: [{ id: 'bb.bigger.p', target: 2, options: [1, 2] }], title: { en: 'Made-up choice' } },
      { id: 'cc.sums', kind: 'keypad', response: 'keypad', time_limit_s: 60, items: Array.from({ length: 10 }, (_, i) => ({ id: `cc.sums.${i}`, shown: `${i} + 1 =`, target: i + 1 })), practice: [{ id: 'cc.sums.p', shown: '1 + 1 =', target: 2 }], title: { en: 'Made-up sums' } },
    ],
  };
}

const full = { picked: pickDemo(madeUpTest(), { lang: 'en', core }).picked, gated: true, caps: CAPS };
const bare = { picked: { read: null, tap: null, type: null }, caps: CAPS };
const contexts = [['a test with all three kinds', full], ['a test with none of them', bare], ['no context at all', undefined]];

/** Every state the page can be in, with the step of the rail it belongs to. */
const STATES = [
  [{ view: 'start' }, 1, 'start'],
  [{ view: 'stage', phase: 'handover' }, 2, 'handover'],
  [{ view: 'stage', phase: 'battery_intro' }, 3, 'hello'],
  [{ view: 'stage', phase: 'audio_check' }, 3, 'sound'],
  [{ view: 'stage', phase: 'instruction', role: 'read', first: true }, 4, 'instruction'],
  [{ view: 'stage', phase: 'practice', role: 'read', first: true }, 4, 'practice'],
  [{ view: 'stage', phase: 'ready', role: 'read', first: true }, 5, 'ready'],
  [{ view: 'stage', phase: 'running', role: 'read', first: true }, 5, 'read'],
  [{ view: 'stage', phase: 'task_end', role: 'read', first: true }, 5, 'read_end'],
  [{ view: 'stage', phase: 'instruction', role: 'tap' }, 6, 'tap'],
  [{ view: 'stage', phase: 'practice', role: 'tap' }, 6, 'tap'],
  [{ view: 'stage', phase: 'running', role: 'tap' }, 6, 'tap'],
  [{ view: 'stage', phase: 'task_end', role: 'tap' }, 6, 'tap'],
  [{ view: 'stage', phase: 'instruction', role: 'type' }, 6, 'type'],
  [{ view: 'stage', phase: 'running', role: 'type' }, 6, 'type'],
  [{ view: 'stage', phase: 'battery_end' }, 7, 'handback'],
  [{ view: 'results' }, 8, 'results'],
];

const sentences = (text) => String(text).split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const words = (s) => s.split(/\s+/).filter(Boolean);

describe('the step rail', () => {
  test('eight steps, in the order a test happens', () => {
    expect(notes.STEPS.map((s) => [s.n, s.label])).toEqual([
      [1, 'The coach starts a test'],
      [2, 'Hand over the phone'],
      [3, 'Jugnu says hello and checks the sound'],
      [4, 'Practice first'],
      [5, 'The child reads aloud'],
      [6, 'Tap and type'],
      [7, 'Hand back'],
      [8, 'Results'],
    ]);
  });

  test.each(STATES)('%j is step %i, note "%s"', (state, step, id) => {
    expect(notes.stepOf(state)).toBe(step);
    const n = notes.noteFor(state, full);
    expect(n.id).toBe(id);
    expect(n.step).toBe(step);
  });

  test('a test whose first task is not read aloud still has a "practice first" step', () => {
    expect(notes.stepOf({ view: 'stage', phase: 'instruction', role: 'tap', first: true })).toBe(4);
    expect(notes.stepOf({ view: 'stage', phase: 'practice', role: 'type', first: true })).toBe(4);
    expect(notes.stepOf({ view: 'stage', phase: 'running', role: 'tap', first: true })).toBe(6);
  });

  test('the coach\'s menu has its own note and keeps the step it was opened on', () => {
    const n = notes.noteFor({ view: 'stage', phase: 'running', role: 'tap', coach_menu: true }, full);
    expect(n.id).toBe('coach_menu');
    expect(n.step).toBe(6);
  });

  test('a state nobody planned for still gets a note with both parts', () => {
    const n = notes.noteFor({ view: 'stage', phase: 'something_new', role: 'other' }, full);
    expect(n.what.length).toBeGreaterThan(20);
    expect(n.how.length).toBeGreaterThan(20);
  });
});

describe.each(contexts)('the notes, for %s', (_name, ctx) => {
  test('every step in the rail has a note with both parts', () => {
    for (const step of notes.STEPS) {
      const mine = notes.NOTES.filter((n) => n.step === step.n);
      expect(mine.length).toBeGreaterThan(0);
      for (const n of mine) {
        const t = notes.textOf(n, ctx);
        expect(typeof t.what).toBe('string');
        expect(typeof t.how).toBe('string');
        expect(t.what.trim().length).toBeGreaterThan(30);
        expect(t.how.trim().length).toBeGreaterThan(30);
      }
    }
  });

  test('no note leaves a blank where a number should be', () => {
    for (const n of notes.NOTES) {
      const t = notes.textOf(n, ctx);
      for (const part of [t.what, t.how, t.demo || '']) {
        expect(part).not.toMatch(/undefined|null|NaN|\{|\}/);
        expect(part).not.toMatch(/\s{2,}/);
      }
    }
  });

  test('short sentences', () => {
    for (const n of notes.NOTES) {
      const t = notes.textOf(n, ctx);
      for (const s of sentences([t.what, t.how, t.demo || ''].join(' '))) {
        expect({ note: n.id, sentence: s, words: words(s).length <= 26 }).toEqual({ note: n.id, sentence: s, words: true });
      }
      // each part is a few sentences, not a page
      expect(sentences(t.what).length).toBeLessThanOrEqual(4);
      expect(sentences(t.how).length).toBeLessThanOrEqual(5);
    }
  });

  test('plain words: nothing an engineer would say to another engineer', () => {
    const jargon = /\b(API|JSON|IndexedDB|MediaRecorder|LLM|endpoint|payload|backend|frontend|iframe|runtime|regex|schema|async|callback|base64|ffmpeg|OpenRouter|kHz|bitrate|localhost|JavaScript|HTTP|URL)\b/i;
    for (const n of notes.NOTES) {
      const t = notes.textOf(n, ctx);
      expect([t.what, t.how, t.demo || ''].join(' ')).not.toMatch(jargon);
    }
  });

  test('none of the words we do not use', () => {
    const all = notes.NOTES.map((n) => Object.values(notes.textOf(n, ctx)).join(' ')).concat(notes.CAVEAT, [notes.STAND_IN, JSON.stringify(notes.END)]).join(' ');
    expect(all).not.toMatch(/revolutionary|AI-powered|chatbot/i);
  });
});

describe('what the notes say about this test', () => {
  test('the numbers come from the task that was picked, not from the note', () => {
    const read = notes.textOf(notes.NOTES.find((n) => n.id === 'read'), full);
    expect(read.demo).toContain('20 seconds');
    expect(read.demo).toContain('60');
    expect(read.demo).toContain('20 of the task\'s 30');
    const tap = notes.textOf(notes.NOTES.find((n) => n.id === 'tap'), full);
    expect(tap.how).toContain('4 wrong answers in a row');
    const type = notes.textOf(notes.NOTES.find((n) => n.id === 'type'), full);
    expect(type.demo).toContain('3 of the task\'s 10');
  });

  test('the waiting Next button is mentioned only when the test file makes it wait', () => {
    const n = notes.NOTES.find((x) => x.id === 'instruction');
    expect(notes.textOf(n, full).what).toMatch(/Next stays pale until Jugnu has finished speaking\./);
    expect(notes.textOf(n, { ...full, gated: false }).what).not.toMatch(/pale/);
  });

  test('a task with no early-stop rule is not said to have one', () => {
    const t = madeUpTest();
    delete t.tasks[1].stop;
    const ctx = { picked: pickDemo(t, { lang: 'en', core }).picked, caps: CAPS };
    expect(notes.textOf(notes.NOTES.find((n) => n.id === 'tap'), ctx).how).not.toMatch(/in a row/);
  });

  test('a task with no clock is not said to have one', () => {
    const t = madeUpTest();
    delete t.tasks[2].time_limit_s;
    const ctx = { picked: pickDemo(t, { lang: 'en', core }).picked, caps: CAPS };
    const type = notes.textOf(notes.NOTES.find((n) => n.id === 'type'), ctx);
    expect([type.what, type.how, type.demo].join(' ')).not.toMatch(/clock|a minute|seconds/);
  });
});

describe('the fixed words', () => {
  test('the stand-in shown while a real test would record', () => {
    expect(notes.STAND_IN).toBe('In a real test the phone is recording now. In this demo the microphone stays off.');
  });

  test('the page says what is true wherever the demo is hosted: no microphone, the demo saves and sends nothing, the host may count visits', () => {
    expect(notes.PRIVACY).toMatch(/microphone is never opened/);
    expect(notes.PRIVACY).toMatch(/demo does not save or send anything you do/);
    // a website that hosts the demo can add its own visit counting, so the page never promises that nothing at all is recorded
    expect(notes.PRIVACY).toMatch(/website it is on may count visits and clicks/);
    expect(notes.PRIVACY).not.toMatch(/[Nn]othing you do here is uploaded or stored/);
  });

  test('the page itself carries the same sentence as the notes', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'jugnu', 'public', 'demo', 'index.html'), 'utf8');
    expect(html).toContain(`<span id="privacy-words">${notes.PRIVACY}</span>`);
  });

  test('the accuracy note quotes the published check, and nothing more', () => {
    const text = notes.CAVEAT.join(' ');
    expect(text).toMatch(/earlier version/);
    expect(text).toMatch(/trained human graders/);
    expect(text).toMatch(/recordings of children in schools/);
    expect(text).toMatch(/1 to 4 percentage points less often than a second grader did/);
    expect(text).toMatch(/large group/);
    expect(text).toMatch(/not close enough to judge one child/);
    expect(text).toMatch(/18 words a minute/);
    expect(text).toMatch(/newer/);
    expect(text).toMatch(/not yet been checked the same way/);
    expect(text).toMatch(/starter test has not been piloted/);
    // no other number may slip in
    expect(text.match(/\d+/g)).toEqual(['1', '4', '18']);
  });

  test('the end card: one command, one link to the code, and where to add items', () => {
    expect(notes.END.run.command).toBe('node jugnu/server.js');
    expect(notes.END.run.link).toBe('https://github.com/Orenda-Project/rumi-platform/tree/main/jugnu');
    expect(notes.END.run.title).toBe('Run it yourself');
    expect(notes.END.items.title).toBe('Add your own items');
    expect(notes.END.items.text).toMatch(/ADD_YOUR_OWN_ITEMS\.md/);
  });
});

describe('the example of AI marking on the results screen', () => {
  const read = full.picked.read;

  test('one mark for each item the demo showed, and numbers that add up', () => {
    const ex = notes.example(read);
    expect(ex.cells).toHaveLength(read.cells.length);
    expect(ex.cells.map((c) => c.show)).toEqual(read.cells);
    for (const c of ex.cells) expect(['right', 'wrong', 'not_reached']).toContain(c.mark);
    const count = (m) => ex.cells.filter((c) => c.mark === m).length;
    expect(ex.attempted).toBe(count('right') + count('wrong'));
    expect(ex.correct).toBe(count('right'));
    expect(count('wrong')).toBeGreaterThan(0);
    expect(count('not_reached')).toBeGreaterThan(0);
    // items not reached come after every item that was
    const firstOff = ex.cells.findIndex((c) => c.mark === 'not_reached');
    expect(ex.cells.slice(firstOff).every((c) => c.mark === 'not_reached')).toBe(true);
    // right answers a minute, over the demo's clock
    expect(ex.per_minute).toBe(Math.round((ex.correct * 60) / read.clock_s));
  });

  test('it is a fixed pattern, the same for every visitor: it cannot be anyone\'s score', () => {
    expect(notes.example(read)).toEqual(notes.example(read));
    expect(notes.example({ ...read, cells: read.cells.slice().reverse() }).cells.map((c) => c.mark)).toEqual(notes.example(read).cells.map((c) => c.mark));
  });

  test('a task with no clock has no per-minute number; no task gives an empty example', () => {
    expect(notes.example({ ...read, clock_s: null }).per_minute).toBeNull();
    expect(notes.example(null)).toEqual({ cells: [], attempted: 0, correct: 0, per_minute: null });
  });

  test('the words for how a task ended are the coach\'s own', () => {
    expect(notes.stopWords('time_up')).toBe('The time ran out.');
    expect(notes.stopWords('consecutive_errors')).toBe('Stopped early after several misses in a row.');
    expect(notes.stopWords('early_stop_first_line')).toBe('Stopped early: the first items were all missed, so Jugnu moved on.');
    expect(notes.stopWords('coach_end')).toMatch(/^Ended by the coach\./);
    expect(notes.stopWords('skipped_incomplete')).toBe('Skipped.');
    expect(notes.stopWords('complete')).toBe('');
    expect(notes.stopWords(undefined)).toBe('');
  });
});
