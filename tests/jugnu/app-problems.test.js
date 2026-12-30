'use strict';

/**
 * When the model provider says no, the pages should say why in words a person can act on ("the key was refused"),
 * not only "could not be marked". The library keeps the last such answer; a call that works clears it.
 */

const createLlm = require('../../jugnu/lib/scoring/llm');

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });

describe('what went wrong at the model provider', () => {
  test('each kind of refusal has its own word', () => {
    const { problemOf } = createLlm;
    expect(problemOf('HTTP 401: User not found.')).toBe('key_refused');
    expect(problemOf('HTTP 403: forbidden')).toBe('key_refused');
    expect(problemOf('HTTP 402: Insufficient credits')).toBe('no_credit');
    expect(problemOf('HTTP 404: No endpoints found')).toBe('model_not_found');
    expect(problemOf('HTTP 400: some/model is not a valid model ID')).toBe('model_not_found');
    expect(problemOf('HTTP 429: rate limited')).toBe('busy');
    expect(problemOf('HTTP 503: upstream')).toBe('provider_down');
    expect(problemOf('fetch failed')).toBe('no_connection');
    // a bad request that is our own doing, or a reply with no JSON, is not the provider's problem
    expect(problemOf('HTTP 400: bad audio')).toBeNull();
    expect(problemOf('no_json')).toBeNull();
  });

  test('a refused key is remembered for that library, and forgotten once a call works', async () => {
    const env = { OPENROUTER_API_KEY: 'sk-or-test-key' };
    const other = { OPENROUTER_API_KEY: 'sk-or-other-key' };
    let next = reply(401, { error: { message: 'User not found.', code: 401 } });
    const llm = createLlm({ env, fetch: async () => next });
    const bad = await llm.chatJSON({ model: 'm', prompt: 'p', attempts: 1 });
    expect(bad.json).toBeNull();
    expect(bad.error).toMatch(/^HTTP 401/);
    expect(bad.error).not.toMatch(/sk-or-test-key/);
    expect(createLlm.lastProblem(env)).toBe('key_refused');
    expect(createLlm.lastProblem(other)).toBeNull();

    next = reply(200, { choices: [{ message: { content: '{"ok":true}' } }], usage: { cost: 0.001 } });
    const good = await llm.chatJSON({ model: 'm', prompt: 'p', attempts: 1 });
    expect(good.json).toEqual({ ok: true });
    expect(createLlm.lastProblem(env)).toBeNull();
  });

  test('no connection is told apart from a refusal', async () => {
    const env = { OPENROUTER_API_KEY: 'sk-or-test-key' };
    const llm = createLlm({ env, fetch: async () => { throw new TypeError('fetch failed'); } });
    await llm.chatJSON({ model: 'm', prompt: 'p', attempts: 1 });
    expect(createLlm.lastProblem(env)).toBe('no_connection');
  });

  test('the marker\'s status carries the word, so the pages can show it', async () => {
    const env = { OPENROUTER_API_KEY: 'sk-or-test-key', FFMPEG_PATH: process.execPath };
    const jugnu = require('../../jugnu/lib')({ dataDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'jugnu-problem-')), env });
    expect(jugnu.scoring.status().problem).toBeUndefined();
    const llm = createLlm({ env, fetch: async () => reply(402, { error: { message: 'Insufficient credits' } }) });
    await llm.chatJSON({ model: 'm', prompt: 'p', attempts: 1 });
    expect(jugnu.scoring.status().problem).toBe('no_credit');
    require('fs').rmSync(jugnu.dataDir, { recursive: true, force: true });
  });
});

describe('trying again after the problem is fixed', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const kit = require('./fixtures/kit');

  afterAll(kit.cleanup);

  test('rows that ended as "could not be marked" go back to waiting and are marked; marked rows are left alone', async () => {
    let works = false;
    const said = kit.model(() => kit.positions(['c', 'c', 'w']));
    const chatJSON = async (call) => (works ? said.chatJSON(call) : { json: null, cost: 0, seconds: 0, model: call.model, error: 'HTTP 401: User not found.' });
    const { jugnu } = kit.make({ scoring: { clipOf: kit.clipOf(30), chatJSON }, extra: { retryDelayMs: 0 } });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.letter_names5', { base_n: 5, cells: [{ i: 0 }, { i: 1 }, { i: 2 }] })] }));
    await kit.sendRecording(jugnu, s.id, 'en.letter_names5');
    await jugnu.scoring.idle();
    expect(jugnu.results(s.id).scoring).toMatchObject({ state: 'failed', why: 'model_failed' });
    // kicking alone does not reopen a row whose three tries are used up
    jugnu.scoring.kick(s.id);
    await jugnu.scoring.idle();
    expect(jugnu.results(s.id).scoring.state).toBe('failed');

    works = true;
    expect(jugnu.scoring.retry(s.id)).toBe(1);
    await jugnu.scoring.idle();
    const r = jugnu.results(s.id);
    expect(r.scoring.state).toBe('done');
    expect(r.tasks[0].summary).toMatchObject({ marked_by: 'model', attempted: 3, correct: 2 });
    // nothing left to retry, and the marks stay as they are
    expect(jugnu.scoring.retry(s.id)).toBe(0);
    expect(jugnu.scoring.retry('no-such-session')).toBe(0);
    expect(fs.existsSync(path.join(os.tmpdir()))).toBe(true);
  });
});
