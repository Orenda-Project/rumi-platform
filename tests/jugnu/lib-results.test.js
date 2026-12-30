'use strict';

/**
 * What a results page reads: the session, one row per task in the order the child took them (the numbers the phone
 * counted for tap and keypad tasks, the state of the recording for spoken ones), the child's level per subject, which
 * tasks have a recording to play back, and where the marking stands. Never a recording's key.
 */

const path = require('path');
const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

describe('results: a task the phone marked', () => {
  test('a tap task shows the phone\'s count, with or without a model key', () => {
    for (const env of [{}, { OPENROUTER_API_KEY: 'sk-or-test' }]) {
      const { jugnu } = kit.make({ env });
      const s = kit.session(jugnu);
      jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start')], results: [kit.tapped('ma.discrimination2')] }));
      const r = jugnu.results(s.id);
      expect(r.tasks).toHaveLength(1);
      expect(r.tasks[0]).toMatchObject({
        taskId: 'ma.discrimination2', mode: 'tap', attempted: 3, correct: 2, optionsN: 2, chanceCorrected: 1, itemsPerMin: 9.5, stopReason: 'done',
        recording: 'none', score: null, title: { en: 'Which is bigger', ur: 'کون سا بڑا ہے' },
        id: 'ma.discrimination2', summary: { marked_by: 'phone', attempted: 3, correct: 2, per_minute: 9.5, stopped: 'done' },
      });
      // nothing here needs a model: the marking is done whether or not there is a key
      expect(r.scoring).toMatchObject({ state: 'done', why: null });
    }
  });

  test('the header: session, child, language, mode', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'battery_end')], results: [kit.tapped('ma.discrimination2')] }));
    const r = jugnu.results(s.id);
    expect(r.session).toMatchObject({ id: s.id, grade: 2, form: kit.FORM.en, block: 'full', status: 'completed', lang: null });
    expect(typeof r.session.startedAt).toBe('string');
    expect(typeof r.session.endedAt).toBe('string');
    expect(r.child).toEqual({ first_name: 'Ali', grade: 2 });
    expect(r).toMatchObject({ lang: 'en', mode: 'proctored' });
  });

  test('an unknown session is not found', () => {
    const { jugnu } = kit.make();
    expect(jugnu.results('no-such-session')).toEqual({ status: 404, error: 'not_found' });
  });

  test('a keypad task shows the keypad numbers', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [{ task_id: 'ma.add2i', mode: 'keypad', scored_on: 'phone', correct: 2, attempted: 3, per_minute: 7, stop_reason: 'time_up', answers: [] }] }));
    expect(jugnu.results(s.id).tasks[0]).toMatchObject({ taskId: 'ma.add2i', mode: 'keypad', attempted: 3, correct: 2, optionsN: null, chanceCorrected: null, itemsPerMin: 7, stopReason: 'time_up', recording: 'none' });
  });
});

describe('results: the child\'s level per subject', () => {
  test('maths from the phone\'s counts alone: numbers not taken, so the first step is not met', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    expect(jugnu.results(s.id).levels).toEqual([
      { subject: 'ma', reached: { taskId: 'ma.discrimination2', title: { en: 'Which is bigger', ur: 'کون سا بڑا ہے' } }, level: 'beginner', pending: false, stop: null },
    ]);
  });

  test('a reading step waits while its recording is not marked, and is counted once it is', async () => {
    const said = kit.model(() => kit.positions(['c', 'c', 'c', 'c', 'w']));
    const { jugnu } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: said.chatJSON } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.letter_names5', { base_n: 5, cells: [{ i: 0 }, { i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }] })] }));
    expect(jugnu.results(s.id).levels).toEqual([{ subject: 'en', reached: { taskId: 'en.letter_names5', title: { en: 'Letter names', ur: 'حروف کے نام' } }, level: null, pending: true, stop: null }]);
    await kit.sendRecording(jugnu, s.id, 'en.letter_names5');
    await jugnu.scoring.idle();
    // 4 of 5 letters: the letters step is met; the words step was not taken
    expect(jugnu.results(s.id).levels).toEqual([{ subject: 'en', reached: { taskId: 'en.letter_names5', title: { en: 'Letter names', ur: 'حروف کے نام' } }, level: 'letters', pending: false, stop: null }]);
  });

  test('with the level switch off there are no levels', () => {
    const { jugnu } = kit.make({ switches: { level: false } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    expect(jugnu.results(s.id)).not.toHaveProperty('levels');
  });
});

describe('results: spoken tasks and their recordings', () => {
  test('a recording that is kept but not marked is "scored later", never a zero', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4', { attempted: 4 })] }));
    await kit.sendRecording(jugnu, s.id, 'en.words4');
    const r = jugnu.results(s.id);
    expect(r.tasks[0]).toMatchObject({ taskId: 'en.words4', mode: 'record', correct: null, itemsPerMin: null, recording: 'scored_later', score: null, summary: { marked_by: null, correct: null } });
    expect(r.recordings).toEqual({ 'en.words4': [{ itemId: null }] });
  });

  test('a marked recording shows its numbers; the page can play it back', async () => {
    const said = kit.model(() => kit.positions(['c', 'w', 'c']));
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: kit.clipOf(30), chatJSON: said.chatJSON } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.letter_names5', { base_n: 5, cells: [{ i: 0 }, { i: 1 }, { i: 2 }] })] }));
    await kit.sendRecording(jugnu, s.id, 'en.letter_names5');
    await jugnu.scoring.idle();
    const r = jugnu.results(s.id);
    expect(r.tasks[0]).toMatchObject({
      taskId: 'en.letter_names5', mode: 'record', recording: 'scored', score: { correct: 2, attempted: 3, per_minute: 4, seconds_used: 30 },
      summary: { marked_by: 'model', attempted: 3, correct: 2, per_minute: 4 },
    });
    expect(r.scoring).toMatchObject({ state: 'done', why: null, tasks: { 'en.letter_names5': { state: 'done' } } });
    expect(r.recordings).toEqual({ 'en.letter_names5': [{ itemId: null }] });
    expect(jugnu.recordingFile(s.id, 'en.letter_names5')).toBe(path.join(dataDir, 'sessions', s.id, 'audio', 'en.letter_names5.webm'));
  });

  test('each spoken answer of a questions task is listed by its question', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [{ task_id: 'en.story_comp_w3', mode: 'oral', attempted: 2, asked: ['en.story_w3.q1', 'en.story_w3.q2'] }] }));
    await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: 'en.story_w3.q1' });
    await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: 'en.story_w3.q2' });
    expect(jugnu.results(s.id).recordings).toEqual({ 'en.story_comp_w3': [{ itemId: 'en.story_w3.q1' }, { itemId: 'en.story_w3.q2' }] });
  });

  test('a skipped task has no recording and waits for none', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4', { stop_reason: 'skipped_end_section' })] }));
    const r = jugnu.results(s.id);
    expect(r.tasks[0]).toMatchObject({ recording: 'none', stopReason: 'skipped_end_section' });
    expect(r.scoring.state).toBe('done');
  });

  test('tasks come in the order the child took them', () => {
    let clock = Date.UTC(2031, 0, 5, 9, 0, 0);
    const { jugnu } = kit.make({ extra: { now: () => new Date(clock) } });
    const s = kit.session(jugnu);
    for (const id of ['ma.missing4', 'en.words4', 'ma.discrimination2']) {
      clock += 1000;
      jugnu.sink.batch(s.id, kit.batch({ results: [id.startsWith('ma.') ? kit.tapped(id) : kit.spoken(id)] }));
    }
    expect(jugnu.results(s.id).tasks.map((t) => t.taskId)).toEqual(['ma.missing4', 'en.words4', 'ma.discrimination2']);
  });

  test('results never carry a recording\'s key, the upload secret or a path on this computer', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4')] }));
    const { pre } = await kit.sendRecording(jugnu, s.id, 'en.words4');
    const text = JSON.stringify(jugnu.results(s.id));
    expect(text).not.toContain(pre.key);
    expect(text).not.toContain(/\/([a-f0-9]{32})\//.exec(pre.key)[1]);
    expect(text).not.toContain(dataDir);
  });
});

describe('results: where the marking stands', () => {
  test('off, and why, when there is no key', async () => {
    const { jugnu } = kit.make({ env: {}, scoring: { clipOf: kit.clipOf() } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4')] }));
    await kit.sendRecording(jugnu, s.id, 'en.words4');
    expect(jugnu.results(s.id).scoring).toEqual({ state: 'off', why: 'OPENROUTER_API_KEY', missing: ['OPENROUTER_API_KEY'], model: 'google/gemini-3.8-flash', tasks: { 'en.words4': { state: 'off', why: 'OPENROUTER_API_KEY' } } });
  });

  test('waiting while a recording has not arrived yet', () => {
    const { jugnu } = kit.make({ env: { OPENROUTER_API_KEY: 'sk-or-test' }, scoring: { clipOf: kit.clipOf() } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4')] }));
    expect(jugnu.results(s.id).scoring).toMatchObject({ state: 'waiting', why: 'recording_not_uploaded', tasks: { 'en.words4': { state: 'waiting', why: 'recording_not_uploaded' } } });
  });
});
