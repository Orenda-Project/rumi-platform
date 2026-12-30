'use strict';

/**
 * Which model marks the recordings. The default is the model the marking prompts were measured with; another one can
 * be named with JUGNU_MODEL (or CHILD_TEST_MODEL_COUNTS, the earlier name), but its marks have not been checked
 * against a person's.
 */

const { get } = require('../env');

const DEFAULT_MODEL = 'google/gemini-3.8-flash';

const modelFor = (env) => get(env, 'model') || DEFAULT_MODEL;

module.exports = { DEFAULT_MODEL, modelFor };
