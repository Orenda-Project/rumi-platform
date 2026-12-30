'use strict';

/**
 * One model call that returns JSON, and never throws.
 *
 * A chat-completions request to OpenRouter (or any provider that speaks the same API, see JUGNU_LLM_BASE_URL), made
 * with Node's own fetch: the prompt, the clip as audio input, temperature 0, and the reply's JSON schema sent as a
 * strict response format so the reply cannot be a malformed object. Answers { json, cost, seconds, model, error }, so
 * the marker can keep each call's cost and time with the marks and carry on when one call fails. Nothing is built or
 * sent when this file is loaded.
 */

const { get } = require('../env');

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
}

// What went wrong the last time the provider was asked, per library (keyed by its environment object), in a word a
// person can act on. Marks are never changed by it: it only lets the pages say "the key was refused" instead of
// "could not be marked". Cleared by the next call that works.
const problems = new WeakMap();
const NO_ENV = {};
const holder = (env) => (env && typeof env === 'object' ? env : NO_ENV);

/** The kind of failure in an error message from complete(): a word, or null when it is not the provider's doing. */
function problemOf(message) {
  const text = String(message || '');
  const m = /^HTTP (\d{3})\b/.exec(text);
  if (m) {
    const code = Number(m[1]);
    if (code === 401 || code === 403) return 'key_refused';
    if (code === 402) return 'no_credit';
    if (code === 404 || (code === 400 && /model/i.test(text))) return 'model_not_found';
    if (code === 429) return 'busy';
    if (code >= 500) return 'provider_down';
    return null;
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network/i.test(text)) return 'no_connection';
  return null;
}

/** The last provider problem for this library's environment, or null. */
function lastProblem(env) { return problems.get(holder(env)) || null; }

function createLlm({ env, fetch: fetchFn } = {}) {
  const send = (...args) => (fetchFn || globalThis.fetch)(...args);
  const keyOf = () => get(env, 'key') || null;
  const urlOf = () => `${String(get(env, 'baseUrl') || DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  // an error is kept with the marks: never with the key in it
  const safe = (text, key) => String(text || '').split(key).join('[key]').slice(0, 200);

  /** One request; the parsed reply, or a throw with the provider's status. */
  async function complete(params, key, signal) {
    const res = await send(urlOf(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Jugnu' },
      body: JSON.stringify(params),
      ...(signal ? { signal } : {}),
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch (_) { body = null; }
    if (!res.ok || (body && body.error && !body.choices)) {
      const why = (body && body.error && (body.error.message || body.error.code)) || text;
      throw new Error(`HTTP ${res.status}: ${String(why || '').slice(0, 160)}`);
    }
    return body || {};
  }

  /**
   * @param {object} p
   * @param {string} p.model
   * @param {string} p.prompt
   * @param {{data: string, format: 'mp3'|'wav'}} [p.audio]  base64 audio
   * @param {string} [p.job]      a label for the call (kept with the marks; never sent)
   * @param {number} [p.maxTokens]
   * @param {AbortSignal} [p.signal]  stops the request (the marker's time limit); a stopped call is not tried again
   * @param {{name: string, schema: object}} [p.schema]  the reply's JSON schema, sent as a strict response format
   */
  async function chatJSON({ model, prompt, audio, maxTokens = 6000, attempts = 2, schema, signal }) {
    const started = Date.now();
    const key = keyOf();
    if (!key) return { json: null, cost: 0, seconds: 0, model, error: 'no_key' };
    const content = [{ type: 'text', text: prompt }];
    if (audio) content.push({ type: 'input_audio', input_audio: { data: audio.data, format: audio.format || 'mp3' } });
    const responseFormat = schema ? { response_format: { type: 'json_schema', json_schema: { name: schema.name, strict: true, schema: schema.schema } } } : {};
    let lastErr = null; let cost = 0;
    const noJson = [];   // per attempt: why the reply held no JSON (never the reply text: it can be a child's words)
    for (let a = 0; a < attempts && !(signal && signal.aborted); a += 1) {
      try {
        const params = {
          model, temperature: 0, max_tokens: maxTokens, ...responseFormat,
          messages: [{ role: 'user', content: content.length === 1 ? prompt : content }],
        };
        const resp = await complete(params, key, signal);
        const u = (resp && resp.usage) || {};
        if (Number.isFinite(u.cost)) cost += u.cost;
        const text = resp && resp.choices && resp.choices[0] && resp.choices[0].message && resp.choices[0].message.content;
        const json = parseJson(text);
        problems.delete(holder(env));
        if (json) return { json, cost, seconds: (Date.now() - started) / 1000, model, error: null };
        lastErr = 'no_json';
        const choice = (resp && resp.choices && resp.choices[0]) || {};
        noJson.push({ finish_reason: choice.finish_reason || null, content_chars: String(text || '').length,
          reasoning_tokens: (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) ?? null,
          completion_tokens: u.completion_tokens ?? null });
      } catch (e) {
        lastErr = safe(e && e.message || e, key);
        const kind = problemOf((e && e.message) || (e && e.cause && e.cause.code) || e);
        if (kind) problems.set(holder(env), kind);
      }
    }
    return { json: null, cost, seconds: (Date.now() - started) / 1000, model, error: lastErr, ...(noJson.length ? { detail: noJson } : {}) };
  }

  return { chatJSON, parseJson };
}

module.exports = createLlm;
module.exports.parseJson = parseJson;
module.exports.problemOf = problemOf;
module.exports.lastProblem = lastProblem;
module.exports.DEFAULT_BASE_URL = DEFAULT_BASE_URL;
