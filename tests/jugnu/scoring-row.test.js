'use strict';

/**
 * scoreRow marks one task's recording: it finds the task as the phone ran it, asks the model about the clip and turns
 * the answer into the numbers a results page shows. These tests call it with stand-ins for the clip and the model (no
 * network, no ffmpeg) and check both what the model is asked and what comes out. One group per kind of task: a letters
 * grid, a words grid, a story, spoken answers to questions, and spoken maths.
 */

const kit = require('./fixtures/kit');
const score = require('../../jugnu/lib/score');
const createBatteries = require('../../jugnu/lib/batteries');

afterAll(kit.cleanup);

const batteries = createBatteries({ dirs: [kit.batteryDir()] });
const SID = 'row-test-session';
const KEY = (task, item) => `jugnu/${SID}/${'a'.repeat(32)}/${task}${item ? `__${item}` : ''}.webm`;

const session = (over = {}) => ({ id: SID, grade: 2, form: kit.FORM.en, item_bank_version: 'sa-battery', status: 'completed', finished_at: '2031-01-05T09:30:00.000Z', ...over });
const row = (block, result = {}, over = {}) => ({
  id: `row-${block}`, session_id: SID, block, lang: null, response_mode: 'record', ai_status: 'failed', ai_reason: 'final:sa_score_later', ai_marks: null,
  audio_r2_key: KEY(block), audio_r2_keys: null, updated_at: '2031-01-05T09:29:00.000Z',
  responses: [{ kind: 'result', mode: 'record', session_id: SID, time_used_ms: 30000, ...result }], ...over,
});
const cells = (n) => Array.from({ length: n }, (_, i) => ({ i }));

/** Everything scoreRow needs that is not the row: the battery, a 30-second clip, the model stand-in. */
function deps(reply, over = {}) {
  const m = kit.model(reply);
  return { calls: m.calls, deps: { phoneBattery: batteries.phoneBattery, clipOf: kit.clipOf(30), chatJSON: m.chatJSON, model: () => 'model:test', env: {}, ...over } };
}
const verdicts = (got) => got.marks.detail.items.map((i) => i.verdict);

describe('a letters grid, shown one letter at a time', () => {
  test('the model is given the letters in order and what a right answer sounds like; the numbers use the phone\'s clock', async () => {
    const d = deps(() => kit.positions(['c', 'w', 'c']));
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(3) }), session(), d.deps);
    expect(got.ok).toBe(true);
    expect(d.calls).toHaveLength(1);
    expect(d.calls[0]).toMatchObject({ model: 'model:test', job: 'child_test.sa_letters', audio: { data: 'AAAA', format: 'mp3' }, maxTokens: 12000 });
    expect(d.calls[0].schema.name).toBe('sa_letters');
    const p = d.calls[0].prompt;
    expect(p).toContain('(grade 2) is doing the timed English LETTER NAME task of an EGRA reading test ALONE on a phone');
    expect(p).toContain('The phone showed 5 letters ONE AT A TIME, in this order, each for a few seconds,');
    expect(p).toContain('the child says each letter\'s NAME (upper or lower case is the same letter); a clear letter SOUND for that letter also counts');
    expect(p).toContain('1: m (m) 2: T (T) 3: a (a) 4: S (S) 5: p (p)');
    expect(p).toContain('For EVERY position 1-5 return v = "c" (correct), "w" (wrong) or "s" (skipped / not reached)');
    // 2 right of the 3 letters reached, in 30 seconds: 4 a minute
    expect(got.marks).toMatchObject({ version: 'sa-marks-v1', task: 'en.letter_names5', correct: 2, attempted: 3, per_minute: 4, seconds_used: 30, model_versions: { counts: 'model:test' } });
    expect(got.marks.detail).toMatchObject({ kind: 'grid', subtask: 'letter_name_identification', variant: null, stopped_by_rule: false, confidence: 0.9 });
    expect(verdicts(got)).toEqual(['correct', 'wrong', 'correct', 'not_reached', 'not_reached']);
    expect(got.marks.detail.items[0]).toMatchObject({ i: 1, ref: 'm', verdict: 'correct', heard: 'x', conf: 0.9 });
    expect(got.marks.meta).toMatchObject({ cost_usd: 0.001, calls: [{ job: 'child_test.sa_letters', model: 'model:test', cost: 0.001, seconds: 1, error: null }] });
  });

  test('an Urdu card is read right to left and each letter carries its name', async () => {
    const d = deps(() => kit.positions(['c', 'c']));
    const got = await score.scoreRow(row('ur.letter_names5', { base_n: 5, cells: cells(2) }), session(), d.deps);
    expect(d.calls[0].prompt).toContain('the timed Urdu LETTER NAME task');
    expect(d.calls[0].prompt).toContain('1: ب (بے) 2: م (میم) 3: ک (کاف) 4: س (سین) 5: ر (رے)');
    expect(got.marks).toMatchObject({ correct: 2, attempted: 2 });
  });

  test('a letter passed over before the last one reached is wrong, not skipped', async () => {
    const d = deps(() => kit.positions(['c', 's', 'c', 's', 's']));
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(3) }), session(), d.deps);
    expect(verdicts(got)).toEqual(['correct', 'wrong', 'correct', 'not_reached', 'not_reached']);
  });

  test('without the phone\'s list of cards the last letter the model heard is the last attempted', async () => {
    const d = deps(() => kit.positions(['c', 'c', 'w', 'c']));
    const got = await score.scoreRow(row('en.letter_names5', { time_used_ms: 20000 }), session(), d.deps);
    expect(got.marks).toMatchObject({ correct: 3, attempted: 4, per_minute: 9, seconds_used: 20 });
  });

  test('letter sounds with the letter gate on: the card goes without the expected answers, and says bare sounds may be heard', async () => {
    const on = deps(() => kit.positions(['c', 'c', 'c', 'c', 'c']), { letterGate: true });
    const got = await score.scoreRow(row('en.letter_sounds5', { cells: cells(5) }), session(), on.deps);
    expect(on.calls[0].prompt).toContain('LETTER SOUND task');
    expect(on.calls[0].prompt).toContain('The clip may hold bare letter sounds (a consonant said on its own, with no vowel)');
    expect(on.calls[0].prompt).toContain('The printed letters in order (position: letter):\n1: m 2: T 3: a 4: S 5: p\n');
    expect(on.calls[0].prompt).toContain('If the clip holds only noise, silence or the phone\'s own voice, and no child saying letters, return found: false and every v = "s".');
    expect(got.marks.detail.letter_gate).toBe('voice_activity');
    expect(got.marks.detail.items[0]).toMatchObject({ verdict: 'correct', clip_s: 30 });

    const off = deps(() => kit.positions(['c', 'c', 'c', 'c', 'c']), { letterGate: false });
    const plain = await score.scoreRow(row('en.letter_sounds5', { cells: cells(5) }), session(), off.deps);
    expect(off.calls[0].prompt).toContain('1: m (/m/) 2: T (/T/)');
    expect(off.calls[0].prompt).not.toContain('bare letter sounds');
    expect(plain.marks.detail).not.toHaveProperty('letter_gate');
  });

  test('a run past the first five (the longer list): the model gets the cards reached; the first five are reported beside the rate', async () => {
    const d = deps(() => kit.positions(['c', 'c', 'w', 'c', 's', 'c']), { ceiling: true, stopRules: true });
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(8), time_used_ms: 60000 }), session(), d.deps);
    expect(d.calls[0].prompt).toContain('The phone showed 8 letters ONE AT A TIME');
    expect(d.calls[0].prompt).toContain('8: D (D)');
    expect(d.calls[0].prompt).not.toContain('9: n');
    // a card that was shown and got no answer is wrong (no response), never "not reached"
    expect(got.marks.detail.items.map((i) => [i.verdict, i.reason || null])).toEqual([
      ['correct', null], ['correct', null], ['wrong', null], ['correct', null], ['wrong', 'no_response'], ['correct', null], ['wrong', 'no_response'], ['wrong', 'no_response'],
    ]);
    expect(got.marks).toMatchObject({ correct: 4, attempted: 8, per_minute: 4, seconds_used: 60 });
    expect(got.marks.detail).toMatchObject({ of_all: 8, of_base: 5, correct_base: 3, stopped_by_rule: false });
  });

  test('a run that stays inside the first five is marked on those five, exactly as without the longer list', async () => {
    const d = deps(() => kit.positions(['c', 'c', 'c', 'w', 'c']), { ceiling: true, stopRules: true });
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(5) }), session(), d.deps);
    expect(d.calls[0].prompt).toContain('The phone showed 5 letters ONE AT A TIME');
    expect(got.marks).toMatchObject({ correct: 4, attempted: 5 });
    expect(got.marks.detail).not.toHaveProperty('of_base');
  });

  test('no clock from the phone: with the longer-list switch on there is no rate until it is known; off, the minute is assumed and said so', async () => {
    const on = deps(() => kit.positions(['c', 'c']), { ceiling: true });
    const a = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(2), time_used_ms: null }), session(), on.deps);
    expect(a.marks).toMatchObject({ correct: 2, attempted: 2, per_minute: null, seconds_used: null });
    expect(a.marks.detail.rate_pending).toBe(true);
    const off = deps(() => kit.positions(['c', 'c']), { ceiling: false });
    const b = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(2), time_used_ms: null }), session(), off.deps);
    expect(b.marks).toMatchObject({ correct: 2, attempted: 2, per_minute: 2, seconds_used: 60 });
    expect(b.marks.detail.seconds_assumed).toBe(true);
  });
});

describe('a words grid', () => {
  test('with the words prompt on, the words go as a numbered list with any accepted forms, answered per position', async () => {
    const d = deps(() => kit.positions(['c', 'c', 'w', 'c', 'c']), { wordsPrompt: true });
    const got = await score.scoreRow(row('en.words4', { base_n: 5, cells: cells(5), time_used_ms: 25000 }), session(), d.deps);
    expect(d.calls[0]).toMatchObject({ job: 'child_test.sa_words' });
    expect(d.calls[0].schema.name).toBe('sa_letters');
    expect(d.calls[0].prompt).toContain('is doing the timed English FAMILIAR WORDS task of an EGRA reading test on a phone');
    expect(d.calls[0].prompt).toContain('The phone showed 5 separate words ONE AT A TIME');
    expect(d.calls[0].prompt).toContain('A local accent or regional pronunciation that keeps it the same word is correct');
    expect(d.calls[0].prompt).toContain('The printed words in order (position: word):\n1: sun (also: son)\n2: hat\n3: pen\n4: cup\n5: map\n');
    expect(got.marks).toMatchObject({ correct: 4, attempted: 5, per_minute: 9.6, seconds_used: 25 });
    expect(got.marks.meta.calls[0]).toMatchObject({ job: 'child_test.sa_words', prompt: 'words_c' });
  });

  test('with it off, the words are read with the story prompt, word by word', async () => {
    const d = deps(() => kit.storyWords(['correct', 'correct', 'wrong', 'correct']), { wordsPrompt: false });
    const got = await score.scoreRow(row('en.words4', { base_n: 5, cells: cells(4) }), session(), d.deps);
    expect(d.calls[0].schema.name).toBe('story_marks');
    expect(d.calls[0].prompt).toContain('is reading aloud from a printed English text for 60 seconds. The exact printed text, word by word, is:\n1:sun 2:hat 3:pen 4:cup 5:map\n');
    expect(verdicts(got)).toEqual(['correct', 'correct', 'wrong', 'correct', 'not_reached']);
    expect(got.marks).toMatchObject({ correct: 3, attempted: 4 });
    expect(got.marks.meta.calls[0]).not.toHaveProperty('prompt');
  });

  test('the first-row rule: a long list with none of its first five right is stopped, and scores 0', async () => {
    const d = deps(() => kit.positions(['w', 'w', 'w', 'w', 'w', 'c', 'c', 'c']), { wordsPrompt: true, ceiling: true, stopRules: true });
    const got = await score.scoreRow(row('en.words4', { base_n: 5, cells: cells(8), time_used_ms: 60000 }), session(), d.deps);
    expect(got.marks).toMatchObject({ correct: 0, attempted: 8, per_minute: 0 });
    expect(got.marks.detail.stopped_by_rule).toBe(true);
    // the short list is always finished: all wrong there is "all wrong", never "stopped early"
    const short = deps(() => kit.positions(['w', 'w', 'w', 'w', 'w']), { wordsPrompt: true, ceiling: true, stopRules: true });
    const five = await score.scoreRow(row('en.words4', { base_n: 5, cells: cells(5) }), session(), short.deps);
    expect(five.marks.detail.stopped_by_rule).toBe(false);
  });

  test('without the stop-rules switch a list with no stop of its own is never stopped', async () => {
    const d = deps(() => kit.positions(['w', 'w', 'w', 'w', 'w', 'c', 'c', 'c']), { wordsPrompt: true, ceiling: true, stopRules: false });
    const got = await score.scoreRow(row('en.words4', { base_n: 5, cells: cells(8), time_used_ms: 60000 }), session(), d.deps);
    expect(got.marks).toMatchObject({ correct: 3, attempted: 8 });
    expect(got.marks.detail.stopped_by_rule).toBe(false);
  });
});

describe('a story read aloud for a minute', () => {
  const read = (n, wrong = []) => kit.storyWords(Array.from({ length: n }, (_, k) => (wrong.includes(k + 1) ? 'wrong' : 'correct')));

  test('the model is given the printed words; words attempted go to the word the child tapped', async () => {
    const d = deps(() => read(20, [5]));
    const got = await score.scoreRow(row('en.story_w3', { time_used_ms: 40000, last_word_index: 17, stop_reason: 'done' }), session(), d.deps);
    expect(d.calls[0]).toMatchObject({ job: 'child_test.sa_story' });
    expect(d.calls[0].prompt).toContain('reading aloud from a printed English text for 60 seconds');
    expect(d.calls[0].prompt).toContain('1:Sara 2:has 3:a 4:red 5:kite 6:today. 7:She');
    expect(d.calls[0].prompt).toContain('30:it.');
    // tapped the 18th word: the two words the model heard after it are not counted
    expect(got.marks).toMatchObject({ correct: 17, attempted: 18, per_minute: 25.5, seconds_used: 40 });
    expect(got.marks.detail).toMatchObject({ kind: 'passage', stopped_by_rule: false, last_word_tapped: 18 });
    expect(got.marks.detail).not.toHaveProperty('last_word_source');
    expect(got.marks.detail.items).toHaveLength(30);
  });

  test('the last word from the recording: the model\'s last word decides and the tap is the check', async () => {
    const d = deps(() => read(18), { lastWordFromRecording: true });
    const agree = await score.scoreRow(row('en.story_w3', { time_used_ms: 40000, last_word_index: 17 }), session(), d.deps);
    expect(agree.marks.detail).toMatchObject({ last_word_tapped: 18, last_word_source: 'recording', last_word_heard: 18, last_word_check: 'agree' });
    // a tap on line 1 against a reading that reached line 3: more than a line apart
    const differ = await score.scoreRow(row('en.story_w3', { time_used_ms: 40000, last_word_index: 4 }), session(), d.deps);
    expect(differ.marks).toMatchObject({ attempted: 18, correct: 18 });
    expect(differ.marks.detail).toMatchObject({ last_word_tapped: 5, last_word_heard: 18, last_word_check: 'differ' });
  });

  test('a result that says who confirmed the last word uses the recording whatever the switch says', async () => {
    const d = deps(() => read(12), { lastWordFromRecording: false });
    const got = await score.scoreRow(row('en.story_w3', { time_used_ms: 40000, last_word_index: 11, last_word_how: 'confirm' }), session(), d.deps);
    expect(got.marks.detail).toMatchObject({ last_word_source: 'recording', last_word_heard: 12, last_word_check: 'agree' });
  });

  test('the story minute: a run that stopped before the last line is rated on the whole minute', async () => {
    const d = deps(() => read(18, [5]), { storyMinute: true });
    const got = await score.scoreRow(row('en.story_w3', { time_used_ms: 40000, last_word_index: 17, stop_reason: 'done' }), session(), d.deps);
    expect(got.marks).toMatchObject({ correct: 17, attempted: 18, per_minute: 17, seconds_used: 60 });
    expect(got.marks.detail.minute).toBe('full_60');
  });

  test('the story minute: a run that reached the last line keeps the time the child used', async () => {
    const d = deps(() => read(27), { storyMinute: true });
    const got = await score.scoreRow(row('en.story_w3', { time_used_ms: 40000, last_word_index: 26, stop_reason: 'done' }), session(), d.deps);
    expect(got.marks).toMatchObject({ correct: 27, attempted: 27, per_minute: 40.5, seconds_used: 40 });
    expect(got.marks.detail.minute).toBe('last_line_reached');
  });

  test('the first-line rule: nothing right on the first line stops the story at 0', async () => {
    const d = deps(() => kit.storyWords(['wrong', 'wrong', 'skipped', 'wrong', 'wrong', 'wrong', 'correct', 'correct']));
    const got = await score.scoreRow(row('en.story_w3', { time_used_ms: 30000 }), session(), d.deps);
    expect(got.marks).toMatchObject({ correct: 0, attempted: 8, per_minute: 0 });
    expect(got.marks.detail.stopped_by_rule).toBe(true);
  });
});

describe('spoken answers to questions', () => {
  const answers = { 'en.story_w3.q1': ['a kite', 'correct'], 'en.story_w3.q2': ['to the shop', 'wrong'], 'en.story_w3.q3': ['strong', 'correct'], 'ur.story_w3.q1': ['گیند', 'correct'], 'ur.story_w3.q2': ['', 'no_answer'] };
  const byQuestion = ({ prompt }) => ({ questions: [...prompt.matchAll(/\[([a-z]{2}\.story_w3\.q\d)\]/g)].map((m) => ({ id: m[1], answer: answers[m[1]][0], verdict: answers[m[1]][1], confidence: 0.8 })) });
  const asked = ['en.story_w3.q1', 'en.story_w3.q2', 'en.story_w3.q3'];
  const oral = (block, ids, clips) => row(block, { mode: 'oral', asked: ids }, { response_mode: 'oral', audio_r2_key: null, audio_r2_keys: clips.map((id) => ({ i: id, key: KEY(block, id) })) });

  test('one clip per question: each is marked on its own against its accepted answers; a question with no clip is no answer', async () => {
    const d = deps(byQuestion);
    const got = await score.scoreRow(oral('en.story_comp_w3', asked, asked.slice(0, 2)), session(), d.deps);
    expect(d.calls).toHaveLength(2);
    expect(d.calls[0]).toMatchObject({ job: 'child_test.sa_questions' });
    expect(d.calls[0].schema.name).toBe('sa_questions');
    expect(d.calls[0].prompt).toBe('A child in a Pakistani government school (grade 1-5), alone with a phone and wearing headphones, answers questions about a passage the child has just read on the phone, in an English EGRA task. The clip holds the child\'s spoken answer to ONE question, the one listed. Judge the meaning, in any language or wording: CORRECT if it gives the right information, WRONG if it is incorrect or the child says they do not know, NO_ANSWER if nothing audible is said. Use each item\'s accepted and rejected answers and rubric.\nITEMS:\n1. [en.story_w3.q1] What does Sara have?\n   accept: a kite | a red kite\n   reject: a ball\n   rubric: -\nReturn ONLY JSON: {"questions":[{"id":"<id>","answer":"<the child\'s answer as heard>","verdict":"correct|wrong|no_answer","confidence":<0-1>}]}');
    expect(got.marks).toMatchObject({ task: 'en.story_comp_w3', correct: 1, of: 3 });
    expect(got.marks.detail.items).toEqual([
      { i: 1, id: 'en.story_w3.q1', verdict: 'correct', heard: 'a kite', conf: 0.8, clip: true },
      { i: 2, id: 'en.story_w3.q2', verdict: 'wrong', heard: 'to the shop', conf: 0.8, clip: true },
      { i: 3, id: 'en.story_w3.q3', verdict: 'no_answer', heard: '', conf: null, clip: false },
    ]);
  });

  test('one clip for the whole task: the model marks every asked question from it', async () => {
    const d = deps(byQuestion);
    const r = row('en.story_comp_w3', { mode: 'oral', asked }, { response_mode: 'oral' });
    const got = await score.scoreRow(r, session(), d.deps);
    expect(d.calls).toHaveLength(1);
    expect(d.calls[0].prompt).toContain('The clip holds the child\'s answers to the questions below, in order.');
    expect(d.calls[0].prompt).toContain('3. [en.story_w3.q3] How is the wind?');
    expect(got.marks).toMatchObject({ correct: 2, of: 3 });
  });

  test('an Urdu task with the no-echo switch on tells the model a repeated question is not an answer; English does not', async () => {
    const sentence = 'A repetition of the question, or of the phone\'s own words, is not an answer: if that is all the child says, mark it NO_ANSWER.';
    const ur = deps(byQuestion, { noEchoUr: true });
    const got = await score.scoreRow(oral('ur.story_comp_w3', ['ur.story_w3.q1', 'ur.story_w3.q2'], ['ur.story_w3.q1', 'ur.story_w3.q2']), session(), ur.deps);
    expect(ur.calls[0].prompt).toContain(`in an Urdu EGRA task.`);
    expect(ur.calls[0].prompt).toContain(sentence);
    expect(ur.calls[0].prompt).toContain('1. [ur.story_w3.q1] علی کے پاس کیا ہے؟\n   accept: گیند | نئی گیند\n   reject: کتاب');
    expect(got.marks).toMatchObject({ correct: 1, of: 2 });
    const en = deps(byQuestion, { noEchoUr: true });
    await score.scoreRow(oral('en.story_comp_w3', asked, asked), session(), en.deps);
    expect(en.calls[0].prompt).not.toContain(sentence);
    const off = deps(byQuestion, { noEchoUr: false });
    await score.scoreRow(oral('ur.story_comp_w3', ['ur.story_w3.q1'], ['ur.story_w3.q1']), session(), off.deps);
    expect(off.calls[0].prompt).not.toContain(sentence);
  });

  test('one recording for the whole part: each answer is cut from it by the phone\'s marks, a second before the answer to the next question', async () => {
    const cuts = [];
    const d = deps(byQuestion, { sliceOf: async (key, windows) => { cuts.push({ key, windows }); return windows.map((w) => ({ base64: 'BBBB', durationSec: w.to_s - w.from_s })); } });
    const r = row('en.story_comp_w3', { mode: 'oral', asked: asked.slice(0, 2), rec_section: true, rec_marks: [
      { item_id: 'en.story_w3.q1', ask_ms: 1000, answer_ms: 3000, end_ms: 6000 }, { item_id: 'en.story_w3.q2', ask_ms: 7000, answer_ms: 9000, end_ms: 12000 },
    ] }, { response_mode: 'oral' });
    const got = await score.scoreRow(r, session(), d.deps);
    expect(cuts).toEqual([{ key: KEY('en.story_comp_w3'), windows: [{ item_id: 'en.story_w3.q1', from_s: 2, to_s: 7 }, { item_id: 'en.story_w3.q2', from_s: 8, to_s: 14.5 }] }]);
    expect(d.calls.map((c) => c.audio.data)).toEqual(['BBBB', 'BBBB']);
    expect(got.marks.detail.section).toBe(true);
    expect(got.marks).toMatchObject({ correct: 1, of: 2 });
  });

  test('the stop rules: questions after a story read to fewer than 10 words are not reached, 0, and the model is never asked', async () => {
    const d = deps(byQuestion, { stopRules: true });
    const passages = new Map([['en.story_w3', { stopped: false, pending: false, attempted: 6 }]]);
    const got = await score.scoreRow(oral('en.story_comp_w3', asked, asked), session({ passages }), d.deps);
    expect(d.calls).toHaveLength(0);
    expect(got.marks).toMatchObject({ correct: 0, of: 3 });
    expect(got.marks.detail).toMatchObject({ stopped_by_rule: true, stop_detail: 'comprehension', stop_why: 'under_10_words', of_all: 3, of_asked: 0 });
    expect(verdicts(got)).toEqual(['not_reached', 'not_reached', 'not_reached']);
    const stopped = await score.scoreRow(oral('en.story_comp_w3', asked, asked), session({ passages: new Map([['en.story_w3', { stopped: true, pending: false, attempted: 30 }]]) }), d.deps);
    expect(stopped.marks.detail.stop_why).toBe('first_line');
    const read = await score.scoreRow(oral('en.story_comp_w3', asked, asked), session({ passages: new Map([['en.story_w3', { stopped: false, pending: false, attempted: 18 }]]) }), d.deps);
    expect(read.marks).toMatchObject({ correct: 2, of: 3 });
    expect(read.marks.detail).toMatchObject({ stopped_by_rule: false, of_all: 3, of_asked: 3 });
  });
});

describe('questions answered by tapping one of four (marked on the phone, then held to the reading floor)', () => {
  const tapRow = () => ({
    id: 'row-mcq', session_id: SID, block: 'en.story_mcq_w3', response_mode: 'tap', ai_status: 'failed', ai_reason: 'final:sa_score_later', ai_marks: null, audio_r2_key: null, audio_r2_keys: null,
    responses: [
      { kind: 'result', task_id: 'en.story_mcq_w3', mode: 'tap', correct: 2, incorrect: 1, attempted: 3, options_n: 4, per_minute: null, stop_reason: 'done', of_all: 3, asked: ['en.story_w3.q1', 'en.story_w3.q2', 'en.story_w3.q3'] },
      { kind: 'answer', item_id: 'en.story_w3.q1', ok: true }, { kind: 'answer', item_id: 'en.story_w3.q2', ok: false }, { kind: 'answer', item_id: 'en.story_w3.q3', ok: true },
    ],
  });

  test('a story read far enough: the phone\'s count stands, and no model is asked', async () => {
    const d = deps(() => { throw new Error('the model must not be called'); });
    const got = await score.scoreRow(tapRow(), session({ passages: new Map([['en.story_w3', { stopped: false, pending: false, attempted: 18 }]]) }), d.deps);
    expect(d.calls).toHaveLength(0);
    expect(got.marks).toEqual({
      version: 'sa-marks-v1', task: 'en.story_mcq_w3', correct: 2, of: 3, tap_correct: 2, tap_attempted: 3, options_n: 4, chance_corrected: 1.67, items_per_min: null, stop_reason: 'done',
      detail: { kind: 'mcq', stopped_by_rule: false, gate_checked: true, stop_why: null, of_all: 3, of_asked: 3 },
      meta: { seconds: 0, cost_usd: 0, calls: [] },
    });
  });

  test('a story read to fewer than 10 words: the taps are kept but none is credited', async () => {
    const d = deps(null);
    const got = await score.scoreRow(tapRow(), session({ passages: new Map([['en.story_w3', { stopped: false, pending: false, attempted: 4 }]]) }), d.deps);
    expect(got.marks).toMatchObject({ correct: 0, of: 3, tap_correct: 0, tap_attempted: 3, chance_corrected: 0 });
    expect(got.marks.detail).toMatchObject({ kind: 'mcq', stopped_by_rule: true, stop_detail: 'comprehension', stop_why: 'under_10_words', gated: true, of_asked: 0, raw: { tap_correct: 2, tap_attempted: 3 } });
    expect(got.marks.detail.items.map((i) => [i.id, i.verdict, i.raw_verdict])).toEqual([['en.story_w3.q1', 'not_reached', 'correct'], ['en.story_w3.q2', 'not_reached', 'wrong'], ['en.story_w3.q3', 'not_reached', 'correct']]);
  });

  test('no story marks to check against: the phone\'s count stands and says it was not checked', async () => {
    const got = await score.scoreRow(tapRow(), session(), deps(null).deps);
    expect(got.marks).toMatchObject({ correct: 2, of: 3 });
    expect(got.marks.detail).toMatchObject({ gate_checked: false, stopped_by_rule: false });
  });
});

describe('spoken maths', () => {
  test('each sum and its answer go to the model; untimed, so correct of the sums', async () => {
    const d = deps(() => kit.positions(['c', 'w', 's']));
    const got = await score.scoreRow(row('ma.add2i'), session(), d.deps);
    expect(d.calls[0]).toMatchObject({ job: 'child_test.sa_oral_maths' });
    expect(d.calls[0].prompt).toContain('is doing an EGMA maths task: it says aloud the answer to each sum shown, worked out in its head. The phone showed the items ONE AT A TIME, in this order.');
    expect(d.calls[0].prompt).toContain('1: shown "4 + 5" → correct answer 9\n2: shown "12 + 6" → correct answer 18\n3: shown "7 + 8" → correct answer 15');
    expect(got.marks).toMatchObject({ task: 'ma.add2i', correct: 1, of: 3 });
    expect(got.marks.detail.items.map((i) => [i.id, i.ref, i.verdict, i.answer])).toEqual([['ma.add2i.01', '4 + 5', 'correct', 9], ['ma.add2i.02', '12 + 6', 'wrong', 18], ['ma.add2i.03', '7 + 8', 'not_reached', 15]]);
  });

  test('with the child-only switch on, the model is told to mark only what the child said', async () => {
    const on = deps(() => kit.positions(['c', 'c', 'c']), { childOnlyAnswer: true });
    await score.scoreRow(row('ma.add2i'), session(), on.deps);
    expect(on.calls[0].prompt).toContain('Mark only the child\'s own answer for each item (a self-correction by the child counts). Ignore every other speaker, adult or child');
    const off = deps(() => kit.positions(['c', 'c', 'c']));
    await score.scoreRow(row('ma.add2i'), session(), off.deps);
    expect(off.calls[0].prompt).not.toContain('Mark only the child\'s own answer');
  });

  test('reading numbers aloud is timed: right per minute on the time used', async () => {
    const d = deps(() => kit.positions(['c', 'c', 'c', 'w', 'c', 'c']));
    const got = await score.scoreRow(row('ma.number_id8', { cells: cells(6), time_used_ms: 24000 }), session(), d.deps);
    expect(d.calls[0].prompt).toContain('the NAME of each number shown');
    expect(got.marks).toMatchObject({ correct: 5, attempted: 6, per_minute: 12.5, seconds_used: 24 });
  });

  test('the stop rules: times tables after no right adding or taking-away answer are not counted; the raw marks are kept', async () => {
    const d = deps(() => kit.positions(['c', 'w']), { stopRules: true });
    const got = await score.scoreRow(row('ma.mul2i'), session({ sums: { known: true, pending: false, right: false } }), d.deps);
    expect(got.marks).toMatchObject({ correct: 0, of: 2 });
    expect(got.marks.detail).toMatchObject({ stop_detail: 'multiplication', gated: true, raw: { correct: 1, of: 2 } });
    expect(got.marks.detail.items.map((i) => [i.verdict, i.raw_verdict])).toEqual([['not_reached', 'correct'], ['not_reached', 'wrong']]);
    const counted = await score.scoreRow(row('ma.mul2i'), session({ sums: { known: true, pending: false, right: true } }), d.deps);
    expect(counted.marks).toMatchObject({ correct: 1, of: 2 });
  });
});

describe('when a row cannot be marked', () => {
  test('the model gave no usable answer: failed, to be tried again', async () => {
    const d = deps(null);
    const got = await score.scoreRow(row('en.letter_names5', { cells: cells(3) }), session(), d.deps);
    expect(got).toMatchObject({ ok: false, reason: 'model_failed', retry: true });
    expect(got.calls[0]).toMatchObject({ job: 'child_test.sa_letters', error: 'no_json' });
  });

  test('the model call threw: failed, to be tried again, and never thrown to the caller', async () => {
    const d = deps(null, { chatJSON: async () => { throw new Error('socket hang up'); } });
    const got = await score.scoreRow(row('en.letter_names5', { cells: cells(3) }), session(), d.deps);
    expect(got).toMatchObject({ ok: false, reason: 'internal_error', retry: true, detail: 'socket hang up' });
  });

  test('the model did not answer in time: a timeout, to be tried again', async () => {
    const d = deps(null, { chatJSON: () => new Promise(() => {}), limits: { model: 30 } });
    const got = await score.scoreRow(row('en.letter_names5', { cells: cells(3) }), session(), d.deps);
    expect(got).toMatchObject({ ok: false, reason: 'timeout', retry: true });
  });

  test('the recording could not be read: failed, to be tried again', async () => {
    const d = deps(null, { clipOf: async () => { throw new Error('no such file'); } });
    const got = await score.scoreRow(row('en.letter_names5', { cells: cells(3) }), session(), d.deps);
    expect(got).toMatchObject({ ok: false, reason: 'internal_error', retry: true });
  });

  test('a task the test file does not have is never guessed', async () => {
    const got = await score.scoreRow(row('en.nothing_here'), session(), deps(null).deps);
    expect(got).toEqual({ ok: false, reason: 'task_not_in_bank', retry: true });
  });

  test('a recording on a task that is not a spoken one has no marker', async () => {
    const got = await score.scoreRow(row('ma.discrimination2'), session(), deps(null).deps);
    expect(got).toEqual({ ok: false, reason: 'no_scorer_for_kind', retry: false });
  });
});

describe('the optional speech gate (off unless switched on)', () => {
  const gateOn = { JUGNU_SPEECH_GATE: 'on' };

  test('off: a very short clip still goes to the model', async () => {
    const d = deps(() => kit.positions(['c']), { clipOf: kit.clipOf(0.4) });
    const got = await score.scoreRow(row('en.words4', { cells: cells(1) }), session(), d.deps);
    expect(d.calls).toHaveLength(1);
    expect(got.marks.detail).not.toHaveProperty('no_speech');
  });

  test('on: a clip shorter than the shortest answer holds no answer and is sent nowhere', async () => {
    const d = deps(() => kit.positions(['c']), { clipOf: kit.clipOf(0.4), env: gateOn, wordsPrompt: true });
    const got = await score.scoreRow(row('en.words4', { base_n: 5, cells: cells(2) }), session(), d.deps);
    expect(d.calls).toHaveLength(0);
    expect(got.marks).toMatchObject({ correct: 0 });
    expect(got.marks.detail).toMatchObject({ no_speech: true, no_speech_items: 5, confidence_band: 'low' });
    expect(got.marks.detail.items.every((i) => i.verdict === 'not_reached' && i.no_speech === true && i.conf === 0)).toBe(true);
    expect(got.marks.meta.calls[0]).toMatchObject({ job: 'child_test.sa_speech_gate', model: 'duration', words: 0, clip_s: 0.4 });
  });

  test('on: the shortest answer can be set', async () => {
    const d = deps(() => kit.positions(['c']), { clipOf: kit.clipOf(0.4), env: { ...gateOn, JUGNU_MIN_SPEECH_S: '0.3' } });
    await score.scoreRow(row('en.words4', { cells: cells(1) }), session(), d.deps);
    expect(d.calls).toHaveLength(1);
  });

  test('on: when the model itself says no child is heard, its marks do not stand', async () => {
    const d = deps(() => ({ ...kit.positions(['c', 'c']), found: false }), { env: gateOn });
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(2) }), session(), d.deps);
    expect(d.calls).toHaveLength(1);
    expect(got.marks).toMatchObject({ correct: 0 });
    expect(got.marks.detail.no_speech).toBe(true);
    // off, the same answer stands as the model gave it
    const off = deps(() => ({ ...kit.positions(['c', 'c']), found: false }));
    const stands = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(2) }), session(), off.deps);
    expect(stands.marks).toMatchObject({ correct: 2 });
  });

  test('on, letter tasks with the letter gate: a voice check on the clip itself decides, with no speech-to-text', async () => {
    const quiet = { samples: new Int16Array(16000 * 3), rate: 16000 };
    const d = deps(() => kit.positions(['c', 'c', 'c']), { env: gateOn, letterGate: true, pcmOf: async () => quiet, speechOf: async () => { throw new Error('speech-to-text must not be called'); } });
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(3) }), session(), d.deps);
    expect(d.calls).toHaveLength(0);
    expect(got.marks.meta.calls[0]).toMatchObject({ job: 'child_test.sa_speech_gate', model: 'voice_activity', vad_pass: false, vad_voiced_ms: 0 });
    expect(got.marks.detail.items[0]).toMatchObject({ verdict: 'not_reached', no_speech: true, reason: 'no_voice', vad_pass: false });

    // bursts of sound with pauses between them: a child saying letters
    const loud = new Int16Array(16000 * 3);
    for (let i = 0; i < loud.length; i += 1) loud[i] = Math.floor(i / 4000) % 2 === 0 ? Math.round(12000 * Math.sin(i / 5)) : Math.round(20 * Math.sin(i / 3));
    const heard = deps(() => kit.positions(['c', 'c', 'c']), { env: gateOn, letterGate: true, pcmOf: async () => ({ samples: loud, rate: 16000 }) });
    const marked = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(3) }), session(), heard.deps);
    expect(heard.calls).toHaveLength(1);
    expect(marked.marks).toMatchObject({ correct: 3, attempted: 3 });
    expect(marked.marks.detail.items[0]).toMatchObject({ verdict: 'correct', vad_pass: true });
  });

  test('on, with a speech-to-text function supplied: a clip in which it hears no word holds no answer', async () => {
    const d = deps(() => kit.positions(['c', 'c']), { env: gateOn, speechOf: async () => ({ words: 0, text: '', model: 'stt:test', cost: 0.002, seconds: 1 }) });
    const got = await score.scoreRow(row('en.words4', { cells: cells(2) }), session(), d.deps);
    expect(d.calls).toHaveLength(0);
    expect(got.marks.detail.no_speech).toBe(true);
    expect(got.marks.meta.calls[0]).toMatchObject({ job: 'child_test.sa_speech_gate', model: 'stt:test', words: 0 });
  });
});

describe('the optional second-voice flag (off unless switched on)', () => {
  test('on: each clip is also asked whether another person is heard; a flag, never a change of mark', async () => {
    const d = deps(({ job }) => (job === 'child_test.sa_second_voice' ? { second_voice: true, who: 'adult', confidence: 0.9 } : kit.positions(['c', 'w', 'c'])), { env: { JUGNU_SECOND_VOICE: 'on' } });
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(3) }), session(), d.deps);
    expect(d.calls.map((c) => c.job).sort()).toEqual(['child_test.sa_letters', 'child_test.sa_second_voice']);
    expect(got.marks).toMatchObject({ correct: 2, attempted: 3 });
    expect(got.marks.detail).toMatchObject({ second_voice: true, second_voice_clips: 1, second_voice_checked: 1 });
    expect(got.marks.detail.items.every((i) => i.second_voice === true)).toBe(true);
  });

  test('off: no such call and no such field', async () => {
    const d = deps(() => kit.positions(['c']));
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(1) }), session(), d.deps);
    expect(d.calls).toHaveLength(1);
    expect(got.marks.detail).not.toHaveProperty('second_voice');
  });

  test('a check that fails is "not checked", never a failed row', async () => {
    const d = deps(({ job }) => { if (job === 'child_test.sa_second_voice') throw new Error('down'); return kit.positions(['c']); }, { env: { JUGNU_SECOND_VOICE: 'on' } });
    const got = await score.scoreRow(row('en.letter_names5', { base_n: 5, cells: cells(1) }), session(), d.deps);
    expect(got.ok).toBe(true);
    expect(got.marks.detail).toMatchObject({ second_voice: false, second_voice_checked: 0 });
  });
});

describe('when a row is ready to be marked', () => {
  const NOW = Date.parse('2031-01-05T09:31:00.000Z');
  const oralRow = (clips, over = {}) => ({ ...row('en.story_comp_w3', { mode: 'oral', asked: ['q1', 'q2'] }, { response_mode: 'oral', audio_r2_key: null, audio_r2_keys: clips.map((i) => ({ i, key: `k-${i}` })) }), ...over });

  test('a read-aloud task is ready as soon as its recording is there', () => {
    expect(score.ready(row('en.words4'), session(), NOW)).toBe(true);
  });

  test('a row with no result yet is not ready', () => {
    expect(score.ready({ ...row('en.words4'), responses: [] }, session(), NOW)).toBe(false);
  });

  test('spoken answers wait for every asked clip, but not past two minutes after the test ended', () => {
    expect(score.ready(oralRow(['q1', 'q2']), session(), NOW)).toBe(true);
    expect(score.ready(oralRow(['q1']), session(), NOW)).toBe(false);
    expect(score.ready(oralRow(['q1']), session(), NOW + 2 * 60 * 1000)).toBe(true);
    // a test still running: two minutes after the row's last clip (09:29:00 here)
    expect(score.ready(oralRow(['q1']), session({ finished_at: null, status: 'in_progress' }), NOW)).toBe(false);
    expect(score.ready(oralRow(['q1']), session({ finished_at: null, status: 'in_progress' }), NOW + 1000)).toBe(true);
  });

  test('with a clip wait set, they are marked once no new clip has come for that long', () => {
    const waiting = oralRow(['q1'], { updated_at: '2031-01-05T09:30:50.000Z' });
    expect(score.ready(waiting, session(), NOW, { clipWaitMs: 5000 })).toBe(true);
    expect(score.ready(waiting, session(), NOW, { clipWaitMs: 30000 })).toBe(false);
  });

  test('under the stop rules, questions wait for their story\'s marks and times tables for the sums before them', () => {
    const pending = new Map([['en.story_w3', { stopped: false, pending: true, attempted: null }]]);
    const marked = new Map([['en.story_w3', { stopped: false, pending: false, attempted: 20 }]]);
    expect(score.ready(oralRow(['q1', 'q2']), session({ stopRules: true, passages: pending }), NOW)).toBe(false);
    expect(score.ready(oralRow(['q1', 'q2']), session({ stopRules: true, passages: marked }), NOW)).toBe(true);
    expect(score.ready(row('ma.mul2i'), session({ stopRules: true, sums: { known: true, pending: true, right: false } }), NOW)).toBe(false);
    expect(score.ready(row('ma.mul2i'), session({ stopRules: true, sums: { known: true, pending: false, right: true } }), NOW)).toBe(true);
    // the story itself never waits on itself
    expect(score.ready(row('en.story_w3'), session({ stopRules: true, passages: pending }), NOW)).toBe(true);
  });
});
