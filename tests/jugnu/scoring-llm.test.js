'use strict';

/**
 * One model call per clip: a chat-completions request with the prompt and the audio, temperature 0 and a strict JSON
 * shape for the reply. The call never throws: it answers { json, cost, seconds, model, error }. Here the provider is a
 * stand-in for fetch, so the request itself can be looked at.
 */

const createLlm = require('../../jugnu/lib/scoring/llm');
const models = require('../../jugnu/lib/scoring/models');
const kit = require('./fixtures/kit');

const KEY = 'sk-or-test-not-a-real-key';
const SCHEMA = { name: 'sa_letters', schema: { type: 'object', additionalProperties: false, required: ['found'], properties: { found: { type: 'boolean' } } } };
const ask = (llm, more = {}) => llm.chatJSON({ model: 'vendor/model-a', prompt: 'Mark this clip.', schema: SCHEMA, audio: { data: 'QUJD', format: 'mp3' }, job: 'child_test.sa_letters', maxTokens: 12000, ...more });

describe('the model call', () => {
  test('the request: where it goes, the key, the prompt and the clip, temperature 0, a strict reply shape', async () => {
    const provider = kit.fakeFetch({ found: true });
    const llm = createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch: provider.fetch });
    const got = await ask(llm);
    expect(got).toMatchObject({ json: { found: true }, cost: 0.0012, model: 'vendor/model-a', error: null });
    expect(typeof got.seconds).toBe('number');
    expect(provider.calls).toHaveLength(1);
    const call = provider.calls[0];
    expect(call.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(call.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });
    expect(call.body).toEqual({
      model: 'vendor/model-a',
      temperature: 0,
      max_tokens: 12000,
      response_format: { type: 'json_schema', json_schema: { name: 'sa_letters', strict: true, schema: SCHEMA.schema } },
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Mark this clip.' }, { type: 'input_audio', input_audio: { data: 'QUJD', format: 'mp3' } }] }],
    });
  });

  test('a prompt with no clip goes as plain text; the label for the call is never sent', async () => {
    const provider = kit.fakeFetch({ found: true });
    const llm = createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch: provider.fetch });
    await llm.chatJSON({ model: 'vendor/model-a', prompt: 'Text only.', job: 'child_test.sa_second_voice' });
    expect(provider.calls[0].body.messages).toEqual([{ role: 'user', content: 'Text only.' }]);
    expect(provider.calls[0].body).not.toHaveProperty('job');
    expect(provider.calls[0].body).not.toHaveProperty('response_format');
    expect(provider.calls[0].body.max_tokens).toBe(6000);
  });

  test('another address for the provider can be set', async () => {
    const provider = kit.fakeFetch({ found: true });
    const llm = createLlm({ env: { OPENROUTER_API_KEY: KEY, JUGNU_LLM_BASE_URL: 'http://localhost:9999/v1/' }, fetch: provider.fetch });
    await ask(llm);
    expect(provider.calls[0].url).toBe('http://localhost:9999/v1/chat/completions');
  });

  test('a reply that is not JSON is asked for once more, then reported as no_json with why, never the reply itself', async () => {
    let n = 0;
    const fetch = async () => {
      n += 1;
      const payload = { choices: [{ message: { content: 'The child said some letters.' }, finish_reason: 'length' }], usage: { cost: 0.001, completion_tokens: 12000, completion_tokens_details: { reasoning_tokens: 11990 } } };
      return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
    };
    const got = await ask(createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch }));
    expect(n).toBe(2);
    expect(got).toMatchObject({ json: null, error: 'no_json', cost: 0.002 });
    expect(got.detail).toEqual([{ finish_reason: 'length', content_chars: 28, reasoning_tokens: 11990, completion_tokens: 12000 }, { finish_reason: 'length', content_chars: 28, reasoning_tokens: 11990, completion_tokens: 12000 }]);
    expect(JSON.stringify(got)).not.toContain('some letters');
  });

  test('JSON wrapped in other text is still read', async () => {
    const fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Here you go:\n```json\n{"found": false}\n```' } }], usage: {} }) });
    expect((await ask(createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch }))).json).toEqual({ found: false });
  });

  test('a refusal by the provider is an error with its status, tried twice; the key is never in the error', async () => {
    let n = 0;
    const fetch = async () => { n += 1; return { ok: false, status: 401, text: async () => JSON.stringify({ error: { message: `No auth credentials found for ${KEY}` } }) }; };
    const got = await ask(createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch }));
    expect(n).toBe(2);
    expect(got.json).toBeNull();
    expect(got.error).toMatch(/^HTTP 401/);
    expect(got.error).not.toContain(KEY);
  });

  test('a network failure is an error, never a throw', async () => {
    const got = await ask(createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch: async () => { throw new Error('getaddrinfo ENOTFOUND'); } }));
    expect(got).toMatchObject({ json: null, error: 'getaddrinfo ENOTFOUND' });
  });

  test('with no key the call answers no_key and nothing is sent', async () => {
    const provider = kit.fakeFetch({ found: true });
    const got = await ask(createLlm({ env: {}, fetch: provider.fetch }));
    expect(got).toMatchObject({ json: null, error: 'no_key' });
    expect(provider.calls).toHaveLength(0);
  });

  test('a call that is stopped (the marker\'s time limit) is not tried again', async () => {
    let n = 0;
    const stop = new AbortController();
    const fetch = async (url, init) => { n += 1; stop.abort(); if (init.signal.aborted) throw new Error('This operation was aborted'); return null; };
    const got = await ask(createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch }), { signal: stop.signal });
    expect(n).toBe(1);
    expect(got.json).toBeNull();
  });

  test('nothing is built or sent when the module is loaded', () => {
    let called = 0;
    createLlm({ env: { OPENROUTER_API_KEY: KEY }, fetch: async () => { called += 1; } });
    expect(called).toBe(0);
  });
});

describe('which model', () => {
  test('the model the prompts were measured with, unless another is named', () => {
    expect(models.DEFAULT_MODEL).toBe('google/gemini-3.8-flash');
    expect(models.modelFor({})).toBe('google/gemini-3.8-flash');
    expect(models.modelFor({ CHILD_TEST_MODEL_COUNTS: 'vendor/model-a' })).toBe('vendor/model-a');
    expect(models.modelFor({ CHILD_TEST_MODEL_COUNTS: 'vendor/model-a', JUGNU_MODEL: 'vendor/model-b' })).toBe('vendor/model-b');
    expect(models.modelFor({ JUGNU_MODEL: '  ' })).toBe('google/gemini-3.8-flash');
  });
});
