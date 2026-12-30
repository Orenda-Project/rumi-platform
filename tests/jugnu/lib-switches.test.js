'use strict';

/**
 * The switches decide how a recording is marked and what a results page shows. Out of the box they hold the values
 * the test was fielded with; each can be changed by an environment variable or by an option, and a value that makes no
 * sense leaves the fielded one in place.
 */

const switches = require('../../jugnu/lib/switches');
const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

// The fielded values, written out here on purpose: a change to a default must be a change to this list too.
const FIELDED = {
  stopRules: true,
  variantWait: true,
  coachLastWord: true,
  letterGate: true,
  noEchoUr: true,
  childOnlyAnswer: false,
  ceiling: true,
  mcqFloor: true,
  wordsPrompt: true,
  storyMinute: true,
  level: true,
  storyReadOn: 180,
};

describe('switches', () => {
  test('the defaults are the fielded values', () => {
    expect(switches.read({})).toEqual(FIELDED);
    expect(switches.DEFAULTS).toEqual(FIELDED);
  });

  test('every switch says in plain words what it does and which variable changes it', () => {
    expect(Object.keys(switches.SWITCHES).sort()).toEqual(Object.keys(FIELDED).sort());
    for (const [name, s] of Object.entries(switches.SWITCHES)) {
      expect(typeof s.does).toBe('string');
      expect(s.does.length).toBeGreaterThan(20);
      expect(s.env).toMatch(/^JUGNU_SWITCH_[A-Z_]+$/);
      expect(s.fielded).toEqual(FIELDED[name]);
    }
  });

  test('an environment variable turns a switch off or on', () => {
    expect(switches.read({ JUGNU_SWITCH_STOP_RULES: 'off' }).stopRules).toBe(false);
    expect(switches.read({ JUGNU_SWITCH_STOP_RULES: 'false' }).stopRules).toBe(false);
    expect(switches.read({ JUGNU_SWITCH_STOP_RULES: '0' }).stopRules).toBe(false);
    expect(switches.read({ JUGNU_SWITCH_CHILD_ONLY_ANSWER: 'on' }).childOnlyAnswer).toBe(true);
    expect(switches.read({ JUGNU_SWITCH_CHILD_ONLY_ANSWER: 'true' }).childOnlyAnswer).toBe(true);
    expect(switches.read({ JUGNU_SWITCH_CHILD_ONLY_ANSWER: '1' }).childOnlyAnswer).toBe(true);
  });

  test('a value that is neither on nor off leaves the fielded value', () => {
    expect(switches.read({ JUGNU_SWITCH_STOP_RULES: 'maybe' }).stopRules).toBe(true);
    expect(switches.read({ JUGNU_SWITCH_STOP_RULES: '' }).stopRules).toBe(true);
    expect(switches.read({ JUGNU_SWITCH_CHILD_ONLY_ANSWER: 'yes please' }).childOnlyAnswer).toBe(false);
  });

  test('the story read-on is off, on (the default total), or a whole number of seconds from 61 to 600', () => {
    expect(switches.read({ JUGNU_SWITCH_STORY_READ_ON: 'off' }).storyReadOn).toBe(false);
    expect(switches.read({ JUGNU_SWITCH_STORY_READ_ON: 'on' }).storyReadOn).toBe(true);
    expect(switches.read({ JUGNU_SWITCH_STORY_READ_ON: '240' }).storyReadOn).toBe(240);
    expect(switches.read({ JUGNU_SWITCH_STORY_READ_ON: '30' }).storyReadOn).toBe(180);
    expect(switches.read({ JUGNU_SWITCH_STORY_READ_ON: '9999' }).storyReadOn).toBe(180);
  });

  test('an option wins over the environment; an unknown name is ignored', () => {
    expect(switches.read({ JUGNU_SWITCH_LEVEL: 'on' }, { level: false, somethingElse: true })).toEqual({ ...FIELDED, level: false });
    expect(switches.read({}, { storyReadOn: 90 }).storyReadOn).toBe(90);
    expect(switches.read({}, { storyReadOn: 5 }).storyReadOn).toBe(180);
    expect(switches.read({}, { stopRules: 'off' }).stopRules).toBe(true);
  });

  test('the library reads them once per call, so a change to the environment is seen without a restart', () => {
    const env = {};
    const { jugnu } = kit.make({ env });
    expect(jugnu.switches()).toEqual(FIELDED);
    env.JUGNU_SWITCH_LEVEL = 'off';
    expect(jugnu.switches().level).toBe(false);
  });

  test('every environment variable the library reads is listed in one place', () => {
    const env = require('../../jugnu/lib/env'); // eslint-disable-line global-require
    const names = env.NAMES;
    for (const s of Object.values(switches.SWITCHES)) expect(names).toContain(s.env);
    for (const n of ['OPENROUTER_API_KEY', 'JUGNU_MODEL', 'CHILD_TEST_MODEL_COUNTS', 'FFMPEG_PATH', 'JUGNU_SCORING', 'JUGNU_SPEECH_GATE', 'JUGNU_SECOND_VOICE', 'JUGNU_KEEP_AUDIO']) expect(names).toContain(n);
    // and the comment block at the top of that file names each of them, for the .env template
    const text = require('fs').readFileSync(require.resolve('../../jugnu/lib/env'), 'utf8'); // eslint-disable-line global-require
    const header = text.slice(0, text.indexOf('*/'));
    for (const n of names) expect(header).toContain(n);
  });

  test('nothing in the library reads the environment directly: only env.js does', () => {
    const fs = require('fs'); // eslint-disable-line global-require
    const path = require('path'); // eslint-disable-line global-require
    const root = path.join(__dirname, '..', '..', 'jugnu', 'lib');
    const files = fs.readdirSync(root, { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
    expect(files.length).toBeGreaterThan(10);
    const direct = files.filter((f) => f !== 'env.js' && /process\.env\b/.test(fs.readFileSync(path.join(root, f), 'utf8')));
    expect(direct).toEqual([]);
  });
});
