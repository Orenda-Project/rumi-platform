'use strict';

/**
 * The parts with no file, network or clock in them: the phone's own marks, the level ladder, the two ways of scoring
 * the story's questions, the letter lists, the test file as the marker reads it, and the small text helpers.
 */

const { phoneMarks } = require('../../jugnu/lib/marks');
const { levelsOf, LADDERS, STORY_FLOOR_WORDS } = require('../../jugnu/lib/level');
const { egraOf, lineOf } = require('../../jugnu/lib/egra-comp');
const letterLists = require('../../jugnu/lib/letter-lists');
const { countsTask, withCounts } = require('../../jugnu/lib/counts');
const createBatteries = require('../../jugnu/lib/batteries');
const { clean, same } = require('../../jugnu/lib/scoring/text-norm');
const { lastWordIndex } = require('../../jugnu/lib/last-word-hint');
const { verdictsFrom } = require('../../jugnu/lib/scoring/story');
const score = require('../../jugnu/lib/score');
const kit = require('./fixtures/kit');
const { battery } = require('./fixtures/battery');

afterAll(kit.cleanup);

describe('the phone\'s marks', () => {
  test('tap: right minus wrong over (options - 1), never below 0; no correction with one option', () => {
    expect(phoneMarks({ mode: 'tap', correct: 6, incorrect: 3, attempted: 9, options_n: 4, per_minute: 11.2, stop_reason: 'time_up' }))
      .toEqual({ tap_correct: 6, tap_attempted: 9, options_n: 4, chance_corrected: 5, items_per_min: 11.2, stop_reason: 'time_up' });
    expect(phoneMarks({ mode: 'tap', correct: 1, incorrect: 5, attempted: 6, options_n: 2 }).chance_corrected).toBe(0);
    expect(phoneMarks({ mode: 'tap', correct: 3, incorrect: 1, attempted: 4, options_n: 1 }).chance_corrected).toBeNull();
    expect(phoneMarks({ mode: 'tap', correct: 2, incorrect: 1, attempted: 3, options_n: 4 }).chance_corrected).toBe(1.67);
  });

  test('keypad and keyboard: the counts; a spoken task has no phone marks', () => {
    expect(phoneMarks({ mode: 'keypad', correct: 4, attempted: 5, per_minute: 8 })).toEqual({ keypad_correct: 4, keypad_attempted: 5, items_per_min: 8, stop_reason: null });
    expect(phoneMarks({ mode: 'keyboard', correct: 4, attempted: 5 })).toMatchObject({ keypad_correct: 4 });
    expect(phoneMarks({ mode: 'record', correct: 4 })).toBeNull();
    expect(phoneMarks({ mode: 'oral' })).toBeNull();
  });
});

describe('the level ladder', () => {
  const scored = (block, correct, detail = {}, more = {}) => ({ block, response_mode: 'record', ai_status: 'scored', ai_marks: { correct, ...more, detail: { items: [], ...detail } }, responses: [{ kind: 'result', mode: 'record', stop_reason: 'done' }] });
  const tap = (block, correct, attempted, more = {}) => ({ block, response_mode: 'tap', ai_status: 'scored', ai_marks: { tap_correct: correct, tap_attempted: attempted }, responses: [{ kind: 'result', mode: 'tap', correct, attempted, stop_reason: 'done', ...more }] });
  const five = { items: [1, 2, 3, 4, 5] };

  test('reading climbs letters, words, story, comprehension, and stops at the first step not met', () => {
    const rows = [scored('en.letter_names5', 4, five), scored('en.words4', 4, five), scored('en.story_w3', STORY_FLOOR_WORDS, { kind: 'passage' }), scored('en.story_comp_w3', 1, { of_all: 3 })];
    expect(levelsOf(rows, [])).toEqual([{ subject: 'en', reached: { taskId: 'en.story_comp_w3', title: null }, level: 'story', pending: false, stop: null }]);
    rows[3] = scored('en.story_comp_w3', 2, { of_all: 3 });
    expect(levelsOf(rows, [])[0].level).toBe('comprehension');
    rows[1] = scored('en.words4', 3, five);
    expect(levelsOf(rows, [])[0].level).toBe('letters');
    rows[0] = scored('en.letter_names5', 3, five);
    expect(levelsOf(rows, [])[0].level).toBe('beginner');
  });

  test('a longer list is judged on its first items, the fixed part every child sees', () => {
    const long = scored('en.words4', 9, { items: new Array(12).fill(0), of_all: 12, of_base: 5, correct_base: 4 });
    expect(levelsOf([scored('en.letter_names5', 5, five), long], [])[0].level).toBe('words');
  });

  test('maths pools the two comparing parts and the taking-away and times parts', () => {
    const rows = [scored('ma.number_id8', 6, { items: new Array(8).fill(0) }), tap('ma.discrimination2', 3, 3), tap('ma.missing4', 3, 4), scored('ma.add2i', 2, { items: [1, 2, 3] }, { of: 3 }), scored('ma.sub2i', 1, { items: [1, 2] }, { of: 2 }), scored('ma.mul2i', 1, { items: [1, 2] }, { of: 2 })];
    const itemsOf = (id) => ({ 'ma.discrimination2': 3, 'ma.missing4': 4 }[id] || null);
    expect(levelsOf(rows, [], { itemsOf })).toEqual([{ subject: 'ma', reached: { taskId: 'ma.mul2i', title: null }, level: 'sub_mul', pending: false, stop: null }]);
  });

  test('why a subject stopped: the coach ended it, or the child gave no answer', () => {
    const rows = [scored('en.letter_names5', 1, five)];
    expect(levelsOf(rows, [{ type: 'end_section', task_id: 'en.words4' }])[0].stop).toBe('coach');
    expect(levelsOf(rows, [{ type: 'incomplete_move_on', task_id: 'en.letter_names5', data: { reason: 'silence' } }])[0].stop).toBe('no_answer');
    expect(levelsOf(rows, [{ type: 'end_section', task_id: 'ma.add2i' }])[0].stop).toBeNull();
  });

  test('the ladders name the parts by the end of their task id', () => {
    expect(LADDERS.reading.map((r) => r.level)).toEqual(['letters', 'words', 'story', 'comprehension']);
    expect(LADDERS.maths.map((r) => r.level)).toEqual(['numbers', 'comparing', 'add', 'sub_mul']);
  });
});

describe('the story\'s questions scored two ways', () => {
  const file = battery('en');
  const passage = (attempted, stopped = false) => ({ block: 'en.story_w3', ai_marks: { attempted, correct: attempted, detail: { kind: 'passage', stopped_by_rule: stopped, variant: null } } });
  const comp = (verdicts) => ({ block: 'en.story_comp_w3', response_mode: 'oral', responses: [{ kind: 'result', mode: 'oral' }], ai_marks: { correct: verdicts.filter((v) => v === 'correct').length, of: verdicts.length, detail: { kind: 'questions', items: verdicts.map((v, k) => ({ id: `en.story_w3.q${k + 1}`, verdict: v })) } } });

  test('the standard score counts only the questions about the text read in the first minute', () => {
    // 8 words read: on line 2, so questions 1 and 2 are reached, question 3 (line 3) is not
    expect(egraOf({ comp: comp(['correct', 'wrong', 'correct']), passage: passage(8), battery: file })).toEqual({ correct: 1, of: 3, reached: 2, words: 8, all: { correct: 2, of: 3 } });
    expect(egraOf({ comp: comp(['correct', 'correct', 'correct']), passage: passage(30), battery: file })).toEqual({ correct: 3, of: 3, reached: 3, words: 30, all: { correct: 3, of: 3 } });
  });

  test('a story stopped on its first line reached no question; rows not marked yet give nothing', () => {
    expect(egraOf({ comp: comp(['correct', 'correct', 'correct']), passage: passage(6, true), battery: file })).toMatchObject({ correct: 0, reached: 0, words: 0 });
    expect(egraOf({ comp: { ...comp(['correct']), ai_marks: null }, passage: passage(8), battery: file })).toBeNull();
    expect(egraOf({ comp: comp(['correct']), passage: { block: 'en.story_w3', ai_marks: null }, battery: file })).toBeNull();
  });

  test('which line a word is on', () => {
    const lines = file.tasks.find((t) => t.id === 'en.story_w3').passage.lines;
    expect([1, 6, 7, 30, 31].map((w) => lineOf(lines, w))).toEqual([1, 1, 2, 5, 5]);
    expect(lineOf([], 25)).toBe(3);
    expect(lineOf(lines, 0)).toBe(0);
  });
});

describe('the letter lists', () => {
  test('a card of the plain letters is marked as the letters shown, with their own names', () => {
    const rec = { grid: ['ب', 'ؤ', 'ئ'], answers: ['بے', 'واؤ ہمزہ', 'ہمزہ'], items: [{ show: 'ب', answer: 'بے' }, { show: 'ؤ', answer: 'واؤ ہمزہ' }, { show: 'ئ', answer: 'ہمزہ' }] };
    const plain = letterLists.plainRecord(rec);
    expect(plain.grid).toEqual(['ب', 'و', 'ی']);
    expect(plain.answers).toEqual(['بے', 'واؤ', 'چھوٹی یے']);
    expect(plain.items.map((i) => [i.show, i.answer])).toEqual([['ب', 'بے'], ['و', 'واؤ'], ['ی', 'چھوٹی یے']]);
    expect(rec.grid).toEqual(['ب', 'ؤ', 'ئ']);
  });

  test('the whole-alphabet lists are built from the test file\'s own letter-name task', () => {
    const t = letterLists.letterTaskFor(battery('en'), 'en.letter_names26');
    expect(t).toMatchObject({ id: 'en.letter_names26', repeat: 'from_start', list_version: 1 });
    expect(t.items).toHaveLength(26);
    expect(new Set(t.items.map((i) => i.show.toLowerCase())).size).toBe(26);
    expect(letterLists.letterTaskFor(battery('ur'), 'ur.letter_names38').items).toHaveLength(38);
    expect(letterLists.letterTaskFor(battery('en'), 'en.words4')).toBeNull();
    expect(letterLists.titleFor('ur.letter_names38')).toEqual({ en: 'Letter names', ur: 'حروف کے نام' });
    expect(letterLists.titleFor('en.words4')).toBeNull();
  });

  test('a letters task that repeats is marked on its first pass only', async () => {
    const file = battery('en');
    const cuts = [];
    const said = kit.model(() => kit.positions(new Array(26).fill('c')));
    const cells = [...Array.from({ length: 26 }, (_, i) => ({ i, pass: 1 })), { i: 0, pass: 2 }, { i: 1, pass: 2 }];
    const row = { id: 'r', block: 'en.letter_names26', response_mode: 'record', audio_r2_key: 'k', audio_r2_keys: null, responses: [{ kind: 'result', mode: 'record', time_used_ms: 60000, first_pass_ms: 45000, rec_start_ms: 0, cells }] };
    const got = await score.scoreRow(row, { grade: 2, form: kit.FORM.en }, {
      phoneBattery: () => file, chatJSON: said.chatJSON, clipOf: kit.clipOf(60), env: {},
      sliceOf: async (key, windows) => { cuts.push(windows); return [{ base64: 'CCCC', durationSec: windows[0].to_s }]; },
    });
    expect(cuts).toEqual([[{ from_s: 0, to_s: 45.5 }]]);
    expect(said.calls[0].audio.data).toBe('CCCC');
    expect(got.marks).toMatchObject({ correct: 26, attempted: 26, per_minute: 34.7, seconds_used: 45 });
    expect(got.marks.detail).toMatchObject({ list_version: 1, repeat: { first_pass_s: 45, repeat_cells: 2, clip_to_s: 45.5 } });
  });
});

describe('the test file as the marker reads it', () => {
  const batteries = createBatteries({ dirs: [kit.batteryDir()] });

  test('the page is served one list (first items, then the longer list); the marker gets them apart again', () => {
    const served = battery('en').tasks.find((t) => t.id === 'en.words4');
    expect(served.items).toHaveLength(12);
    expect(served).not.toHaveProperty('ext_items');
    const t = batteries.phoneBattery(2, kit.FORM.en, 'en').tasks.find((x) => x.id === 'en.words4');
    expect(t.base_n).toBe(5);
    expect(t.items.map((i) => i.show)).toEqual(['sun', 'hat', 'pen', 'cup', 'map']);
    expect(t.ext_items.map((i) => i.show)).toEqual(['fish', 'tree', 'milk', 'road', 'lamp', 'bird', 'door']);
    expect(t.grid).toEqual(['sun', 'hat', 'pen', 'cup', 'map']);
    // a task with no longer list is left exactly as it is
    const sums = batteries.phoneBattery(2, kit.FORM.en, 'en').tasks.find((x) => x.id === 'ma.add2i');
    expect(sums).toEqual(battery('en').tasks.find((x) => x.id === 'ma.add2i'));
  });

  test('a file that already keeps the longer list apart is left as it is', () => {
    const task = { id: 'en.words4', base_n: 2, items: [{ show: 'a' }, { show: 'b' }], ext_items: [{ show: 'c', ext: true }], ext_stop: { type: 'first_row', n: 5 } };
    expect(createBatteries.forMarking({ tasks: [task] }).tasks[0]).toBe(task);
  });

  test('the same form in the other language is found by its name; a missing file is null, a bad name is never read', () => {
    expect(batteries.phoneBattery(2, kit.FORM.en, 'ur').lang).toBe('ur');
    expect(batteries.phoneBattery(2, kit.FORM.ur, 'en').lang).toBe('en');
    expect(batteries.phoneBattery(2, 'sa.coach.NOPE.en', 'en')).toBeNull();
    expect(batteries.phoneBattery(2, '../../../etc/passwd', 'en')).toBeNull();
    expect(batteries.phoneBattery(2, 'A', 'en')).toBeNull();
  });

  test('several folders are searched in order: the first that has the file wins', () => {
    const fs = require('fs'); // eslint-disable-line global-require
    const path = require('path'); // eslint-disable-line global-require
    const first = kit.tmpDir('jugnu-overlay-');
    const second = kit.batteryDir();
    fs.writeFileSync(path.join(first, `${kit.FORM.en}.json`), JSON.stringify({ ...battery('en'), version: 'overlay' }));
    const both = createBatteries({ dirs: [first, second] });
    expect(both.phoneBattery(2, kit.FORM.en, 'en').version).toBe('overlay');
    expect(both.phoneBattery(2, kit.FORM.ur, 'ur').version).toBe('test-1');
  });

  test('the question counts of the short form are only ever added from the file\'s own spare items', () => {
    const file = battery('en');
    // the test file has no spare tasks, so every task stays as it is
    expect(withCounts(file).tasks.map((t) => t.items.length)).toEqual(file.tasks.map((t) => t.items.length));
    const spare = { id: 'ma.add2', items: [0, 1, 2, 3, 4].map((k) => ({ id: `s${k}`, shown: `${k} + 1 =`, target: k + 1, src: `test:ma.add2.items[${k}]` })) };
    const short = { id: 'ma.add2i', items: [{ id: 'ma.add2i.01', show: '1 + 1', answer: 2 }, { id: 'ma.add2i.02', show: '2 + 2', answer: 4 }] };
    const counted = countsTask({ tasks: [spare, short] }, short);
    expect(counted.items.map((i) => [i.id, i.show, i.answer])).toEqual([['ma.add2i.01', '1 + 1', 2], ['ma.add2i.02', '2 + 2', 4], ['ma.add2i.03', '2 + 1', 3], ['ma.add2i.04', '3 + 1', 4], ['ma.add2i.05', '4 + 1', 5]]);
  });
});

describe('small text helpers', () => {
  test('words are compared without marks and punctuation; one slip is allowed in a word of four letters or more', () => {
    expect(clean('Kite,')).toBe('kite');
    expect(clean('گیند۔')).toBe('گیند');
    expect(same('kite', 'kites')).toBe(true);
    expect(same('kite', 'bite')).toBe(true);
    expect(same('cat', 'bat')).toBe(false);
    expect(same('kite', 'hill')).toBe(false);
  });

  test('the last word read is found by lining the words heard up with the story', () => {
    const story = 'Sara has a red kite today. She runs up the green hill.'.split(' ');
    expect(lastWordIndex(story, ['sara', 'has', 'a', 'red', 'kite'], 'en')).toEqual({ index: 4, matched: 5 });
    expect(lastWordIndex(story, ['please', 'start', 'sara', 'has', 'louder', 'a', 'red'], 'en')).toEqual({ index: 3, matched: 4 });
    expect(lastWordIndex(story, ['hello'], 'en')).toEqual({ index: null, matched: 0 });
  });

  test('a story reply becomes one verdict per printed word; a word the model left out is skipped', () => {
    expect(verdictsFrom({ words: [{ i: 1, v: 'correct' }, { i: 3, v: 'wrong' }, { i: 9, v: 'correct' }, { i: 2, v: 'nonsense' }] }, 4)).toEqual(['correct', 'skipped', 'wrong', 'skipped']);
    expect(verdictsFrom(null, 2)).toEqual(['skipped', 'skipped']);
  });

  test('the phone and the marker pick the same story variant from the same id', () => {
    expect(score.hash('')).toBe(0x811c9dc5);
    expect(score.hash('a')).toBe(0xe40c292c);
    expect(score.hash('test-session-0001') % 3).toBe(score.hash('test-session-0001') % 3);
  });
});
