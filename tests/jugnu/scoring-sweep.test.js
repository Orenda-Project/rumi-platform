'use strict';

/**
 * Marking runs in the background. A recording that arrives is parked on its task's row; when a model key and ffmpeg are
 * there, the row is claimed, marked and written once. Without them the row simply stays parked, the test itself is
 * never broken, and the same row is marked later once they are there. A row that keeps failing is tried three times and
 * then says why it failed.
 */

const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

const letters = (n) => kit.spoken('en.letter_names5', { base_n: 5, cells: Array.from({ length: n }, (_, i) => ({ i })) });
const KEYED = { OPENROUTER_API_KEY: 'sk-or-test-not-a-real-key' };

/** A session with one letters task recorded and registered. */
async function recorded(jugnu, taskId = 'en.letter_names5', result = letters(3)) {
  const s = kit.session(jugnu);
  jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start')], results: [result] }));
  await kit.sendRecording(jugnu, s.id, taskId);
  return s;
}

describe('scoring.status', () => {
  test('ready with a key and ffmpeg (here: a stand-in for the recording, so ffmpeg is not needed)', () => {
    const { jugnu } = kit.make({ env: KEYED, scoring: { clipOf: kit.clipOf() } });
    expect(jugnu.scoring.status()).toEqual({ ready: true, missing: [], model: 'google/gemini-3.8-flash' });
  });

  test('says what is missing: the key', () => {
    const { jugnu } = kit.make({ env: {}, scoring: { clipOf: kit.clipOf() } });
    expect(jugnu.scoring.status()).toEqual({ ready: false, missing: ['OPENROUTER_API_KEY'], model: 'google/gemini-3.8-flash' });
  });

  test('says what is missing: ffmpeg (a path that is not there)', () => {
    const { jugnu } = kit.make({ env: { ...KEYED, FFMPEG_PATH: '/no/such/folder/ffmpeg' } });
    expect(jugnu.scoring.status()).toEqual({ ready: false, missing: ['ffmpeg'], model: 'google/gemini-3.8-flash' });
  });

  test('says both when both are missing', () => {
    const { jugnu } = kit.make({ env: { FFMPEG_PATH: '/no/such/folder/ffmpeg' } });
    expect(jugnu.scoring.status().missing).toEqual(['OPENROUTER_API_KEY', 'ffmpeg']);
  });

  test('the model can be named: JUGNU_MODEL wins over CHILD_TEST_MODEL_COUNTS', () => {
    expect(kit.make({ env: { CHILD_TEST_MODEL_COUNTS: 'vendor/model-a' } }).jugnu.scoring.status().model).toBe('vendor/model-a');
    expect(kit.make({ env: { CHILD_TEST_MODEL_COUNTS: 'vendor/model-a', JUGNU_MODEL: 'vendor/model-b' } }).jugnu.scoring.status().model).toBe('vendor/model-b');
  });

  test('marking can be switched off outright', () => {
    const { jugnu } = kit.make({ env: { ...KEYED, JUGNU_SCORING: 'off' }, scoring: { clipOf: kit.clipOf() } });
    expect(jugnu.scoring.status()).toEqual({ ready: false, missing: [], model: 'google/gemini-3.8-flash', off: true });
  });
});

describe('a recording is marked in the background', () => {
  test('register starts it; the marks are written once and the row is no longer parked', async () => {
    const said = kit.model(() => kit.positions(['c', 'w', 'c']));
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: kit.clipOf(30), chatJSON: said.chatJSON } });
    const s = await recorded(jugnu);
    await jugnu.scoring.idle();
    const row = kit.readRow(dataDir, s.id, 'en.letter_names5');
    expect(row).toMatchObject({ ai_status: 'scored', ai_reason: null });
    expect(row.ai_marks).toMatchObject({ version: 'sa-marks-v1', task: 'en.letter_names5', correct: 2, attempted: 3, per_minute: 4, seconds_used: 30, model_versions: { counts: 'google/gemini-3.8-flash' } });
    expect(typeof row.ai_scored_at).toBe('string');
    expect(said.calls).toHaveLength(1);
    // asking again changes nothing and costs nothing
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();
    expect(said.calls).toHaveLength(1);
    expect(kit.readRow(dataDir, s.id, 'en.letter_names5').ai_scored_at).toBe(row.ai_scored_at);
  });

  test('the model is given the clip cut from the uploaded file, never a name', async () => {
    const seen = [];
    const said = kit.model(() => kit.positions(['c']));
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: async (key) => { seen.push(key); return { base64: 'AAAA', durationSec: 12 }; }, chatJSON: said.chatJSON } });
    const s = await recorded(jugnu);
    await jugnu.scoring.idle();
    expect(seen).toEqual([kit.readRow(dataDir, s.id, 'en.letter_names5').audio_r2_key]);
    expect(JSON.stringify(said.calls)).not.toContain('Ali');
  });

  test('two kicks at once mark a row once', async () => {
    const said = kit.model(() => kit.positions(['c', 'c', 'c']));
    const slow = async (call) => { await new Promise((r) => setTimeout(r, 20)); return said.chatJSON(call); };
    const { jugnu } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: slow } });
    const s = await recorded(jugnu);
    jugnu.scoring.kick(s.id);
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();
    expect(said.calls).toHaveLength(1);
  });

  test('kick never throws, for any session or none', async () => {
    const { jugnu } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: kit.model(null).chatJSON } });
    expect(() => { jugnu.scoring.kick('no-such-session'); jugnu.scoring.kick(undefined); jugnu.scoring.kick('../x'); }).not.toThrow();
    await expect(jugnu.scoring.idle()).resolves.toBeUndefined();
  });

  test('a whole short test: the story is marked, then its questions against the story\'s marks, then the tapped questions', async () => {
    const reply = ({ job, prompt }) => {
      if (job === 'child_test.sa_story') return kit.storyWords(Array.from({ length: 20 }, () => 'correct'));
      if (job === 'child_test.sa_questions') return { questions: [...prompt.matchAll(/\[(en\.story_w3\.q\d)\]/g)].map((m) => ({ id: m[1], answer: 'a kite', verdict: 'correct', confidence: 0.9 })) };
      return kit.positions(['c', 'c', 'c', 'c', 'c']);
    };
    const said = kit.model(reply);
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: said.chatJSON } });
    const s = kit.session(jugnu);
    const asked = ['en.story_w3.q1', 'en.story_w3.q2', 'en.story_w3.q3'];
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'battery_end')], results: [
      kit.spoken('en.story_w3', { time_used_ms: 40000, last_word_index: 19 }),
      { task_id: 'en.story_comp_w3', mode: 'oral', asked, attempted: 3 },
      { task_id: 'en.story_mcq_w3', mode: 'tap', scored_on: 'phone', correct: 2, incorrect: 1, attempted: 3, options_n: 4, stop_reason: 'done', of_all: 3, asked, answers: asked.map((id, k) => ({ item_id: id, ok: k !== 1 })) },
    ] }));
    // the tapped questions are parked for the reading floor: not marked from the phone alone
    expect(kit.readRow(dataDir, s.id, 'en.story_mcq_w3')).toMatchObject({ ai_marks: null, ai_status: 'failed', ai_reason: 'final:sa_score_later' });
    for (const id of asked) await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: id }); // eslint-disable-line no-await-in-loop
    await jugnu.scoring.idle();
    // the questions waited: their story has no recording yet
    expect(kit.readRow(dataDir, s.id, 'en.story_comp_w3').ai_marks).toBeNull();
    await kit.sendRecording(jugnu, s.id, 'en.story_w3');
    await jugnu.scoring.idle();
    expect(kit.readRow(dataDir, s.id, 'en.story_w3').ai_marks).toMatchObject({ correct: 20, attempted: 20 });
    expect(kit.readRow(dataDir, s.id, 'en.story_comp_w3').ai_marks).toMatchObject({ correct: 3, of: 3, detail: { stopped_by_rule: false, of_all: 3, of_asked: 3 } });
    expect(kit.readRow(dataDir, s.id, 'en.story_mcq_w3').ai_marks).toMatchObject({ correct: 2, of: 3, detail: { kind: 'mcq', gate_checked: true } });
    const r = jugnu.results(s.id);
    expect(r.scoring.state).toBe('done');
    // rows keep the order the phone listed them in, so the last part reached is the tapped questions
    expect(r.tasks.map((t) => t.taskId)).toEqual(['en.story_w3', 'en.story_comp_w3', 'en.story_mcq_w3']);
    expect(r.levels.find((l) => l.subject === 'en')).toMatchObject({ reached: { taskId: 'en.story_mcq_w3' }, pending: false });
  });
});

describe('no key: the test still runs, the recording waits', () => {
  test('the recording is parked, results say marking is off and why; with a key later, a kick marks it', async () => {
    const provider = kit.fakeFetch(() => kit.positions(['c', 'w', 'c']));
    const env = {};
    const { jugnu, dataDir } = kit.make({ env, scoring: { clipOf: kit.clipOf(30), fetch: provider.fetch } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start')], results: [letters(3), kit.tapped('ma.discrimination2')] }));
    const sent = await kit.sendRecording(jugnu, s.id, 'en.letter_names5');
    expect(sent.reg).toEqual({ scoring: 'later' });
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();

    expect(provider.calls).toHaveLength(0);
    expect(kit.readRow(dataDir, s.id, 'en.letter_names5')).toMatchObject({ ai_status: 'failed', ai_reason: 'final:sa_score_later', ai_marks: null, audio_r2_key: sent.pre.key });
    const before = jugnu.results(s.id);
    expect(before.scoring).toMatchObject({ state: 'off', why: 'OPENROUTER_API_KEY', missing: ['OPENROUTER_API_KEY'] });
    expect(before.tasks.find((t) => t.taskId === 'en.letter_names5')).toMatchObject({ recording: 'scored_later', score: null });
    // the tap task was marked on the phone: it needs no model, key or no key
    expect(before.tasks.find((t) => t.taskId === 'ma.discrimination2')).toMatchObject({ correct: 2, attempted: 3, chanceCorrected: 1 });

    env.OPENROUTER_API_KEY = KEYED.OPENROUTER_API_KEY;
    expect(jugnu.scoring.status().ready).toBe(true);
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0].headers.Authorization).toBe(`Bearer ${KEYED.OPENROUTER_API_KEY}`);
    expect(provider.calls[0].body.model).toBe('google/gemini-3.8-flash');
    expect(kit.readRow(dataDir, s.id, 'en.letter_names5')).toMatchObject({ ai_status: 'scored', ai_reason: null, ai_marks: { correct: 2, attempted: 3, meta: { cost_usd: 0.0012 } } });
    const after = jugnu.results(s.id);
    expect(after.scoring).toMatchObject({ state: 'done', why: null });
    expect(after.tasks.find((t) => t.taskId === 'en.letter_names5')).toMatchObject({ recording: 'scored', score: { correct: 2, attempted: 3 } });
  });

  test('kickAll marks every session that was waiting', async () => {
    const provider = kit.fakeFetch(() => kit.positions(['c']));
    const env = {};
    const { jugnu, dataDir } = kit.make({ env, scoring: { clipOf: kit.clipOf(), fetch: provider.fetch } });
    const a = await recorded(jugnu);
    const b = await recorded(jugnu);
    await jugnu.scoring.idle();
    env.OPENROUTER_API_KEY = KEYED.OPENROUTER_API_KEY;
    jugnu.scoring.kickAll();
    await jugnu.scoring.idle();
    expect(kit.readRow(dataDir, a.id, 'en.letter_names5').ai_status).toBe('scored');
    expect(kit.readRow(dataDir, b.id, 'en.letter_names5').ai_status).toBe('scored');
  });
});

describe('no ffmpeg: the recording is kept, unmarked', () => {
  test('parked, the file stays on disk, results say why', async () => {
    const provider = kit.fakeFetch(() => kit.positions(['c']));
    const { jugnu, dataDir } = kit.make({ env: { ...KEYED, FFMPEG_PATH: '/no/such/folder/ffmpeg' }, scoring: { fetch: provider.fetch } });
    const s = await recorded(jugnu);
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();
    expect(provider.calls).toHaveLength(0);
    expect(kit.readRow(dataDir, s.id, 'en.letter_names5')).toMatchObject({ ai_status: 'failed', ai_reason: 'final:sa_score_later', ai_marks: null });
    expect(require('fs').statSync(jugnu.recordingFile(s.id, 'en.letter_names5')).size).toBe(2048); // eslint-disable-line global-require
    expect(jugnu.results(s.id).scoring).toMatchObject({ state: 'off', why: 'ffmpeg', missing: ['ffmpeg'] });
  });
});

describe('a model that keeps failing', () => {
  test('three tries, then failed for good with the reason; results say so', async () => {
    const said = kit.model(null);
    const { jugnu, dataDir, logs } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: said.chatJSON } });
    const s = await recorded(jugnu);
    await jugnu.scoring.idle();
    expect(said.calls).toHaveLength(3);
    expect(kit.readRow(dataDir, s.id, 'en.letter_names5')).toMatchObject({ ai_status: 'failed', ai_reason: 'final:sa_score_failed:model_failed', ai_marks: null });
    const r = jugnu.results(s.id);
    expect(r.scoring).toMatchObject({ state: 'failed', why: 'model_failed', tasks: { 'en.letter_names5': { state: 'failed', why: 'model_failed' } } });
    expect(r.tasks[0]).toMatchObject({ recording: 'scored_later', score: null });
    // it is not tried a fourth time
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();
    expect(said.calls).toHaveLength(3);
    expect(logs.filter((l) => l.event === 'jugnu.scored').map((l) => l.data.reason)).toEqual(['model_failed', 'model_failed', 'model_failed']);
  });

  test('a model that fails twice and then answers: marked on the third try', async () => {
    let n = 0;
    const said = kit.model(() => { n += 1; return n < 3 ? null : kit.positions(['c', 'c', 'c']); });
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: said.chatJSON } });
    const s = await recorded(jugnu);
    await jugnu.scoring.idle();
    expect(said.calls).toHaveLength(3);
    expect(kit.readRow(dataDir, s.id, 'en.letter_names5')).toMatchObject({ ai_status: 'scored', ai_marks: { correct: 3 } });
  });

  test('a recording on a task with no marker fails at once, without a retry', async () => {
    const said = kit.model(null);
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: said.chatJSON } });
    const s = await recorded(jugnu, 'ma.discrimination2', kit.spoken('ma.discrimination2'));
    await jugnu.scoring.idle();
    expect(kit.readRow(dataDir, s.id, 'ma.discrimination2').ai_reason).toBe('final:sa_score_failed:no_scorer_for_kind');
  });

  test('a task the test file does not have waits to be tried again later, it is not failed', async () => {
    const { jugnu, dataDir } = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: kit.model(null).chatJSON } });
    const s = await recorded(jugnu, 'en.new_task', kit.spoken('en.new_task'));
    await jugnu.scoring.idle();
    expect(kit.readRow(dataDir, s.id, 'en.new_task').ai_reason).toBe('final:sa_wait_bank:1');
    expect(jugnu.results(s.id).scoring).toMatchObject({ state: 'waiting' });
  });
});

describe('the sweep that runs on its own', () => {
  test('start and stop: a timer that never keeps the process alive', () => {
    const { jugnu } = kit.make({ env: KEYED, scoring: { clipOf: kit.clipOf(), chatJSON: kit.model(null).chatJSON } });
    expect(jugnu.scoring.start()).toBe(true);
    expect(jugnu.scoring.start()).toBe(false);
    jugnu.scoring.stop();
    expect(jugnu.scoring.start()).toBe(true);
    jugnu.scoring.stop();
  });

  test('out of the box, the first recording that can be marked starts it; with marking off it never starts', async () => {
    const said = kit.model(() => kit.positions(['c']));
    const on = kit.make({ scoring: { clipOf: kit.clipOf(), chatJSON: said.chatJSON, autoSweep: true } });
    await recorded(on.jugnu);
    await on.jugnu.scoring.idle();
    expect(on.jugnu.scoring.start()).toBe(false);
    on.jugnu.scoring.stop();
    const off = kit.make({ env: {}, scoring: { clipOf: kit.clipOf(), autoSweep: true } });
    await recorded(off.jugnu);
    expect(off.jugnu.scoring.start()).toBe(true);
    off.jugnu.scoring.stop();
  });

  test('a sweep of every session marks what was parked, and leaves alone what is older than its window', async () => {
    const provider = kit.fakeFetch(() => kit.positions(['c', 'c']));
    const env = {};
    const { jugnu, dataDir } = kit.make({ env, scoring: { clipOf: kit.clipOf(), fetch: provider.fetch } });
    const old = await recorded(jugnu);
    const fresh = await recorded(jugnu);
    // the first session's row was last written three days ago
    const row = kit.readRow(dataDir, old.id, 'en.letter_names5');
    require('fs').writeFileSync(kit.rowFile(dataDir, old.id, 'en.letter_names5'), JSON.stringify({ ...row, updated_at: new Date(Date.now() - 72 * 3600 * 1000).toISOString() })); // eslint-disable-line global-require
    env.OPENROUTER_API_KEY = KEYED.OPENROUTER_API_KEY;
    expect(await jugnu.scoring.sweep()).toMatchObject({ found: 1, scored: 1 });
    expect(kit.readRow(dataDir, fresh.id, 'en.letter_names5').ai_status).toBe('scored');
    expect(kit.readRow(dataDir, old.id, 'en.letter_names5').ai_reason).toBe('final:sa_score_later');
    // asked for by name, the old one is marked too
    jugnu.scoring.kick(old.id);
    await jugnu.scoring.idle();
    expect(kit.readRow(dataDir, old.id, 'en.letter_names5').ai_status).toBe('scored');
  });
});

describe('marking one file by hand', () => {
  test('scoreFile marks an audio file as one task of a test file, outside any session', async () => {
    const seen = [];
    const said = kit.model(() => kit.positions(['c', 'c', 'w', 'c', 'c']));
    const { jugnu } = kit.make({ scoring: { clipOf: async (key) => { seen.push(key); return { base64: 'AAAA', durationSec: 9 }; }, chatJSON: said.chatJSON } });
    const got = await jugnu.scoring.scoreFile({ file: '/some/recording.m4a', taskId: 'en.words4', form: kit.FORM.en, grade: 3, result: { cells: [0, 1, 2, 3, 4].map((i) => ({ i })), time_used_ms: 15000 } });
    expect(got.ok).toBe(true);
    expect(got.marks).toMatchObject({ task: 'en.words4', correct: 4, attempted: 5, per_minute: 16, seconds_used: 15 });
    expect(said.calls[0].prompt).toContain('(grade 3) is doing the timed English FAMILIAR WORDS task');
    expect(await jugnu.scoring.scoreFile({ file: '/some/recording.m4a', taskId: 'en.nothing_here', form: kit.FORM.en })).toEqual({ ok: false, reason: 'task_not_in_bank', retry: true });
    expect(jugnu.sessions.list()).toEqual([]);
  });
});
