'use strict';

/**
 * The coach's results page (jugnu/public/coach/results.js), run against a small stand-in for the browser's page:
 * what a coach reads for each task. A score is shown only when something was answered, and a failure says why.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'jugnu', 'public', 'coach', 'results.js'), 'utf8');

class El {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.style = {}; this.listeners = {}; this.hidden = false; this.own = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { this.kids.push(c); return c; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  get firstChild() { return this.kids[0] || null; }
  set textContent(v) { this.kids = []; this.own = String(v); }
  get textContent() { return this.own + this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
  /** The visible text, one element per line, hidden parts left out. */
  lines(out = []) {
    if (this.hidden) return out;
    if (this.own) out.push(this.own);
    for (const k of this.kids) { if (typeof k === 'string') out.push(k); else k.lines(out); }
    return out;
  }
}

/** Loads the page's script with `payload` as the server's answer, and returns the page once it has drawn. */
async function page(payload) {
  const byId = {};
  const get = (id) => (byId[id] = byId[id] || new El('div'));
  const ready = {};
  const document = {
    getElementById: get,
    createElement: (tag) => new El(tag),
    createTextNode: (text) => String(text),
    addEventListener: (name, fn) => { ready[name] = fn; },
    body: new El('body'),
    set title(v) { this.t = v; },
  };
  const sandbox = {
    document,
    location: { search: '?s=test-session-0001', origin: 'http://localhost:4747', assign() {} },
    window: { addEventListener() {}, confirm: () => true },
    URLSearchParams,
    fetch: async () => ({ status: 200, ok: true, json: async () => payload }),
    setTimeout: () => 0,
    clearTimeout() {},
    JSON, Date, String, Math, isNaN, isFinite,
  };
  vm.runInNewContext(SOURCE, sandbox);
  ready.DOMContentLoaded();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  return { tasks: get('tasks-body'), marking: get('marking-body'), who: get('who') };
}

const base = (tasks, more = {}) => Object.assign({
  session: { id: 'test-session-0001', status: 'completed', startedAt: '2031-01-05T09:00:00.000Z', endedAt: '2031-01-05T09:10:00.000Z' },
  child: { first_name: 'Sara', grade: 3 }, tasks, recordings: {}, scoring: { state: 'done', why: null, tasks: {} },
}, more);
const task = (id, title, summary, more = {}) => Object.assign({ id, taskId: id, title: { en: title }, recording: 'none', summary }, more);

describe('the results page', () => {
  test('a task the phone marked shows its numbers', async () => {
    const p = await page(base([task('ma.add1', 'Addition, quick', { marked_by: 'phone', attempted: 6, correct: 6, per_minute: 32.4, stopped: 'coach_end' })]));
    expect(p.who.textContent).toBe('Sara · Grade 3');
    expect(p.tasks.lines()).toEqual(['Addition, quick', 'Marked on the phone', '6', 'correct of 6 tried', '· 32.4 a minute', 'Ended by the coach.']);
  });

  test('a task that ended before any answer says so, and shows no "0 of 0"', async () => {
    const p = await page(base([
      task('ma.sub1', 'Subtraction, quick', { marked_by: 'phone', attempted: 0, correct: 0, per_minute: 0, stopped: 'coach_end' }),
      task('ma.sub2', 'Subtraction, harder', { marked_by: 'phone', attempted: 0, correct: 0, per_minute: null, stopped: 'skipped_level2' }),
    ]));
    expect(p.tasks.lines()).toEqual([
      'Subtraction, quick', 'Not taken', 'Ended by the coach.',
      'Subtraction, harder', 'Not taken', 'Not taken: the easier sums came first, and none was right.',
    ]);
  });

  test('a recording the AI heard nothing in is said in words', async () => {
    const p = await page(base(
      [task('en.story_w3', 'Story reading', { marked_by: 'model', attempted: 0, correct: 0, per_minute: 0, stopped: null }, { recording: 'scored' })],
      { recordings: { 'en.story_w3': [{ itemId: null }] } },
    ));
    expect(p.tasks.lines()).toEqual(['Story reading', 'Marked by AI', 'The AI heard no reading it could mark in this recording. Listen to it to check.']);
    expect(p.marking.lines().join(' ')).toMatch(/AI marks are estimates/);
  });

  test('a recording waiting for a key is "recorded, not marked", never a zero', async () => {
    const p = await page(base(
      [task('en.words4', 'Familiar words', { marked_by: null, attempted: null, correct: null, per_minute: null, stopped: null }, { recording: 'scored_later' })],
      { recordings: { 'en.words4': [{ itemId: null }] }, scoring: { state: 'off', why: 'OPENROUTER_API_KEY', tasks: {} } },
    ));
    expect(p.tasks.lines()).toEqual(['Familiar words', 'Recorded, not marked']);
    expect(p.marking.lines().join(' ')).toMatch(/AI marking is off/);
  });

  test('when marking failed, the page says why in words a person can act on', async () => {
    const failed = (problem, why) => page(base(
      [task('en.words4', 'Familiar words', { marked_by: null, attempted: null, correct: null }, { recording: 'scored_later' })],
      { recordings: { 'en.words4': [{ itemId: null }] }, scoring: { state: 'failed', why, problem, tasks: { 'en.words4': { state: 'failed' } } } },
    ));
    expect((await failed('key_refused', 'model_failed')).marking.lines().join(' ')).toMatch(/refused the key\. Check OPENROUTER_API_KEY/);
    expect((await failed('no_credit', 'model_failed')).marking.lines().join(' ')).toMatch(/no credit left/);
    expect((await failed(null, 'model_failed')).marking.lines().join(' ')).toMatch(/did not give a usable answer/);
    expect((await failed(null, 'model_failed')).tasks.lines()).toEqual(['Familiar words', 'Could not be marked']);
  });
});

/** The demo's copy of the results screen (jugnu/public/demo/coach-view.js), handed its tasks the way the demo page does. */
function demoResults(tasks) {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'jugnu', 'public', 'demo', 'coach-view.js'), 'utf8');
  const byId = {};
  const get = (id) => (byId[id] = byId[id] || new El('div'));
  const ready = {};
  const heard = {};
  const parent = { postMessage() {} };
  const location = { origin: 'http://localhost:4747', replace() {} };
  const document = {
    getElementById: get,
    createElement: (tag) => new El(tag),
    createTextNode: (text) => String(text),
    addEventListener: (name, fn) => { ready[name] = fn; },
  };
  const window = {
    JugnuDemo: { notes: require('../../jugnu/public/demo/demo-notes.js') },
    parent,
    addEventListener: (name, fn) => { heard[name] = fn; },
    scrollTo() {},
  };
  vm.runInNewContext(source, { window, document, location, Date, String, Math, Object });
  ready.DOMContentLoaded();
  heard.message({ source: parent, origin: location.origin, data: { type: 'jugnu-demo:coach', view: 'results', child: { first_name: 'Sara', grade: 3 }, tasks } });
  return get('tasks-body');
}

describe("the demo's results screen", () => {
  test('shows the same words as the real page: a count when something was answered, "Not taken" when nothing was', () => {
    const lines = demoResults([
      { kind: 'marked', title: 'Addition, quick', correct: 5, attempted: 6, per_minute: 20, stop_reason: null },
      { kind: 'marked', title: 'Subtraction, quick', correct: 0, attempted: 0, per_minute: null, stop_reason: 'coach_end' },
    ]).lines();
    expect(lines).toEqual([
      'Addition, quick', 'Marked on the phone', '5', 'correct of 6 tried', '· 20 a minute', 'Your real count from this demo.',
      'Subtraction, quick', 'Not taken', 'Ended by the coach. In this demo, "Skip this step" ends a task the same way.',
    ]);
    expect(lines.join(' ')).not.toMatch(/of 0 tried/);
  });
});
