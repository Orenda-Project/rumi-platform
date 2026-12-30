'use strict';

/**
 * The marker for the spoken tasks: a recording of a child reading aloud or answering aloud → marks.
 *
 *   spec.js     the task as the phone ran it (the story version, the short form's counts, a list run past its first items)
 *   prompts.js  what the model is asked, per kind of task
 *   calls.js    reading a clip and asking the model, each inside a time limit
 *   gate.js     the optional speech gate and second-voice flag
 *   timed.js    the arithmetic of a timed task (attempted, correct, per minute)
 *   rules.js    the early-stop rules and the reading floor
 *   tasks.js    marking one recording, by kind: letters / words, story, spoken maths, spoken answers
 *   row.js      scoreRow(row, session, deps): one task's row → its marks; ready(): may it be marked yet
 *   sweep.js    the background side: find waiting rows, claim, mark, write once
 */

const row = require('./row');
const spec = require('./spec');
const prompts = require('./prompts');
const calls = require('./calls');
const gate = require('./gate');
const timed = require('./timed');
const rules = require('./rules');
const createScorer = require('./sweep');

module.exports = {
  scoreRow: row.scoreRow,
  ready: row.ready,
  phoneSpecFor: spec.phoneSpecFor,
  hash: spec.hash,
  createScorer,
  __internals: { ...spec, ...prompts, ...calls, ...gate, ...timed, ...rules, finishPatch: createScorer.finishPatch, bankBackoffMs: createScorer.bankBackoffMs },
};
