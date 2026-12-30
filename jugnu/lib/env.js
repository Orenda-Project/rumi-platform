'use strict';

/**
 * Every environment variable the Jugnu library reads, in one place. No other file in jugnu/lib touches the
 * environment: each one is handed an `env` object (the process's own when none is given), so a test or a server can
 * pass its own. A value is read when it is needed, never when a file is loaded, so a change is seen without a restart.
 *
 * Marking the recordings (all optional; with no key the test still runs and the recordings wait):
 *   OPENROUTER_API_KEY                the key for the model that marks the read-aloud and spoken-answer tasks
 *   JUGNU_MODEL                       the model to ask. Default: google/gemini-3.8-flash
 *   CHILD_TEST_MODEL_COUNTS           the earlier name for JUGNU_MODEL, still read; JUGNU_MODEL wins
 *   JUGNU_LLM_BASE_URL                the address of the model provider. Default: OpenRouter's
 *   FFMPEG_PATH                       where ffmpeg is. Default: "ffmpeg" on the PATH, else an installed ffmpeg package
 *   JUGNU_SCORING                     "off" marks nothing, whatever else is set. Default: on
 *
 * How the marking behaves (each off unless set):
 *   JUGNU_SPEECH_GATE                 "on": a clip too short to hold an answer, a letters clip with no voice in it, or
 *                                     a clip the model says holds no child, counts as no answer
 *   CHILD_TEST_SA_SPEECH_GATE         the earlier name for JUGNU_SPEECH_GATE
 *   JUGNU_MIN_SPEECH_S                with the speech gate: the shortest clip that can hold an answer, in seconds.
 *                                     Default: 0.8
 *   CHILD_TEST_SA_MIN_SPEECH_S        the earlier name for JUGNU_MIN_SPEECH_S
 *   JUGNU_SECOND_VOICE                "on": each clip is also asked whether another person is heard speaking; a flag
 *                                     on the results, never a change of mark (one more model call per clip)
 *   CHILD_TEST_SA_SECOND_VOICE        the earlier name for JUGNU_SECOND_VOICE
 *   JUGNU_CLIP_WAIT_S                 spoken answers that have not all arrived are marked once no new clip has come
 *                                     for this many seconds. Default: two minutes after the test ended
 *   CHILD_TEST_SA_CLIP_WAIT_S         the earlier name for JUGNU_CLIP_WAIT_S
 *   JUGNU_SCORE_MAX_INFLIGHT          how many recordings are marked at once. Default: 24
 *   CHILD_TEST_SA_SCORE_MAX_INFLIGHT  the earlier name for JUGNU_SCORE_MAX_INFLIGHT
 *   JUGNU_SCORE_SINCE_H               the sweep that runs on its own marks recordings up to this many hours old
 *                                     (a kick for one session has no such limit). Default: 48
 *   CHILD_TEST_SA_SCORER_SINCE_H      the earlier name for JUGNU_SCORE_SINCE_H
 *
 * Storage and logging:
 *   JUGNU_KEEP_AUDIO                  "off": no recording is kept; the page is told to keep none either. Default: on
 *   JUGNU_LOG                         "off", "error" (default) or "info": what the library prints
 *
 * The switches (jugnu/lib/switches.js says what each does; "on" or "off"):
 *   JUGNU_SWITCH_STOP_RULES           JUGNU_SWITCH_VARIANT_WAIT        JUGNU_SWITCH_COACH_LAST_WORD
 *   JUGNU_SWITCH_LETTER_GATE          JUGNU_SWITCH_NO_ECHO_UR          JUGNU_SWITCH_CHILD_ONLY_ANSWER
 *   JUGNU_SWITCH_CEILING              JUGNU_SWITCH_MCQ_FLOOR           JUGNU_SWITCH_WORDS_PROMPT
 *   JUGNU_SWITCH_STORY_MINUTE         JUGNU_SWITCH_LEVEL               JUGNU_SWITCH_STORY_READ_ON (also 61-600)
 */

// Each setting and the names it is read from, in order: the first one that is set wins.
const VARS = {
  key: ['OPENROUTER_API_KEY'],
  model: ['JUGNU_MODEL', 'CHILD_TEST_MODEL_COUNTS'],
  baseUrl: ['JUGNU_LLM_BASE_URL'],
  ffmpeg: ['FFMPEG_PATH'],
  scoring: ['JUGNU_SCORING'],
  speechGate: ['JUGNU_SPEECH_GATE', 'CHILD_TEST_SA_SPEECH_GATE'],
  minSpeechS: ['JUGNU_MIN_SPEECH_S', 'CHILD_TEST_SA_MIN_SPEECH_S'],
  secondVoice: ['JUGNU_SECOND_VOICE', 'CHILD_TEST_SA_SECOND_VOICE'],
  clipWaitS: ['JUGNU_CLIP_WAIT_S', 'CHILD_TEST_SA_CLIP_WAIT_S'],
  maxInflight: ['JUGNU_SCORE_MAX_INFLIGHT', 'CHILD_TEST_SA_SCORE_MAX_INFLIGHT'],
  sinceHours: ['JUGNU_SCORE_SINCE_H', 'CHILD_TEST_SA_SCORER_SINCE_H'],
  keepAudio: ['JUGNU_KEEP_AUDIO'],
  log: ['JUGNU_LOG'],
};

// One variable per switch (switches.js holds what each switch does and its fielded value).
const SWITCH_VARS = {
  stopRules: 'JUGNU_SWITCH_STOP_RULES',
  variantWait: 'JUGNU_SWITCH_VARIANT_WAIT',
  coachLastWord: 'JUGNU_SWITCH_COACH_LAST_WORD',
  letterGate: 'JUGNU_SWITCH_LETTER_GATE',
  noEchoUr: 'JUGNU_SWITCH_NO_ECHO_UR',
  childOnlyAnswer: 'JUGNU_SWITCH_CHILD_ONLY_ANSWER',
  ceiling: 'JUGNU_SWITCH_CEILING',
  mcqFloor: 'JUGNU_SWITCH_MCQ_FLOOR',
  wordsPrompt: 'JUGNU_SWITCH_WORDS_PROMPT',
  storyMinute: 'JUGNU_SWITCH_STORY_MINUTE',
  level: 'JUGNU_SWITCH_LEVEL',
  storyReadOn: 'JUGNU_SWITCH_STORY_READ_ON',
};

const NAMES = [...new Set([...Object.values(VARS).flat(), ...Object.values(SWITCH_VARS)])];

/** The environment to read: the one given, else the process's own. */
const source = (env) => env || process.env;

/** A setting's value as a trimmed string, or undefined when none of its names is set. */
function get(env, setting) {
  const from = source(env);
  for (const name of VARS[setting] || []) {
    const v = from[name];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return undefined;
}

/** One named variable, trimmed; undefined when not set. */
function raw(env, name) {
  const v = source(env)[name];
  return v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim();
}

const saysOff = (v) => ['off', 'false', '0', 'no'].includes(String(v || '').toLowerCase());

/** The speech gate and the second-voice flag are on only for the exact value "on". */
const speechGateOn = (env) => get(env, 'speechGate') === 'on';
const secondVoiceOn = (env) => get(env, 'secondVoice') === 'on';

/** The shortest clip that can hold an answer (seconds). */
function minSpeechS(env) {
  const v = get(env, 'minSpeechS');
  const s = Number(v);
  return s >= 0 && v ? s : 0.8;
}

/** How long a questions row may go without a new clip before it is marked (ms); null: wait for the test's end. */
function clipWaitMs(env) {
  const s = Number(get(env, 'clipWaitS'));
  return s > 0 ? s * 1000 : null;
}

function maxInflight(env, fallback) {
  const n = Number(get(env, 'maxInflight'));
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

const sinceHours = (env) => Number(get(env, 'sinceHours')) || 48;
const scoringOff = (env) => saysOff(get(env, 'scoring'));
const keepAudio = (env) => !saysOff(get(env, 'keepAudio'));

module.exports = { VARS, SWITCH_VARS, NAMES, get, raw, speechGateOn, secondVoiceOn, minSpeechS, clipWaitMs, maxInflight, sinceHours, scoringOff, keepAudio };
