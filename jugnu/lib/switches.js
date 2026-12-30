'use strict';

/**
 * The switches: the choices that decide how a recording is marked and what a results page shows. Each default is the
 * value the test was fielded with, so out of the box the marking behaves as it did in the field. Change one with its
 * environment variable ("on" / "off"; see jugnu/lib/env.js) or by passing `switches: { name: value }` to the library;
 * an option wins over the environment, and a value that makes no sense leaves the fielded one in place.
 *
 * The page a child sees has its own switches, which travel inside each test file (its `ui` block): they are not here.
 */

const { SWITCH_VARS, raw } = require('./env');

const SWITCHES = {
  stopRules: {
    fielded: true,
    does: 'Applies the early-stop rules when marking: a long letter or word list with nothing right in its first row scores 0; questions after a story read to fewer than 10 words are not counted; times tables after no right adding or taking-away answer are not counted.',
  },
  variantWait: {
    fielded: true,
    does: 'A story that has several versions waits for its questions to arrive before it is marked, so it is marked against the version the phone actually showed.',
  },
  coachLastWord: {
    fielded: true,
    does: 'The last word a child read in the story is taken from the recording; the word tapped on the phone becomes a cross-check instead of the answer.',
  },
  letterGate: {
    fielded: true,
    does: 'Letter tasks: with the speech gate on, a voice check on the clip itself replaces speech-to-text (a bare letter sound is not a word). The letter-sounds prompt also tells the model that bare sounds may be heard, and is given the card without the expected answers.',
  },
  noEchoUr: {
    fielded: true,
    does: 'Urdu spoken answers: the model is told that repeating the question is not an answer, and the check that distrusts an answer speech-to-text did not hear is skipped for Urdu.',
  },
  childOnlyAnswer: {
    fielded: false,
    does: 'Spoken maths: the model is told to mark only what the child said, and to ignore a number another person says first.',
  },
  ceiling: {
    fielded: true,
    does: 'Timed lists that go on past their first few items: a card shown and left unanswered is wrong (not "not reached"), the first items are reported beside the rate, and a result with no clock gets no rate instead of an assumed minute.',
  },
  mcqFloor: {
    fielded: true,
    does: 'Story questions answered by tapping one of four wait for the story to be marked, and are not counted if the story was read to fewer than 10 words.',
  },
  wordsPrompt: {
    fielded: true,
    does: 'Familiar-word lists are marked with their own prompt (one word at a time, an accent that keeps the word is correct) instead of the story prompt.',
  },
  storyMinute: {
    fielded: true,
    does: 'A story the child stopped reading before its last line is rated over the whole minute, not over the shorter time the child took.',
  },
  level: {
    fielded: true,
    does: 'Results carry a level per subject (how far up the ladder of letters, words, story and questions, or of the maths parts, the child got).',
  },
  storyReadOn: {
    fielded: 180,
    does: 'Results also carry the standard comprehension score: only the questions about the part of the story read in the first minute. On, off, or the total seconds a child may read on for (61 to 600); the page reads the same number from the test file.',
  },
};

for (const name of Object.keys(SWITCHES)) SWITCHES[name].env = SWITCH_VARS[name];

const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(SWITCHES).map(([name, s]) => [name, s.fielded])));

const ON = ['on', 'true', '1', 'yes'];
const OFF = ['off', 'false', '0', 'no'];
const seconds = (n) => Number.isInteger(n) && n >= 61 && n <= 600;

/** A switch's value from text ("on", "off", or seconds for the read-on); undefined when the text says neither. */
function fromText(name, text) {
  const t = String(text).toLowerCase();
  if (ON.includes(t)) return true;
  if (OFF.includes(t)) return false;
  if (name === 'storyReadOn' && /^\d+$/.test(t) && seconds(Number(t))) return Number(t);
  return undefined;
}

/** A switch's value from an option; undefined when it is not a value the switch can take. */
function fromOption(name, v) {
  if (typeof v === 'boolean') return v;
  if (name === 'storyReadOn' && seconds(v)) return v;
  return undefined;
}

/** Every switch's value now: the fielded default, then the environment, then the options. */
function read(env, options = {}) {
  const out = {};
  for (const name of Object.keys(SWITCHES)) {
    let value = SWITCHES[name].fielded;
    const text = raw(env, SWITCHES[name].env);
    if (text !== undefined && fromText(name, text) !== undefined) value = fromText(name, text);
    if (options && options[name] !== undefined && fromOption(name, options[name]) !== undefined) value = fromOption(name, options[name]);
    out[name] = value;
  }
  return out;
}

module.exports = { SWITCHES, DEFAULTS, read };
