'use strict';

/**
 * The library's log. It prints one line per event to the console's error stream: errors by default, everything with
 * JUGNU_LOG=info, nothing with JUGNU_LOG=off. A caller can pass its own `{ info, error }` instead. An event carries a
 * task id and a reason at most: never a child's name, a recording's key or what a child said.
 */

const { get } = require('./env');

function createLog({ env, log } = {}) {
  if (log && typeof log.info === 'function' && typeof log.error === 'function') return log;
  const level = () => String(get(env, 'log') || 'error').toLowerCase();
  const line = (event, data) => `[jugnu] ${event}${data && Object.keys(data).length ? ` ${JSON.stringify(data)}` : ''}`;
  return {
    info(event, data) { if (level() === 'info' || level() === 'debug') console.error(line(event, data)); }, // eslint-disable-line no-console
    error(event, data) { if (level() !== 'off') console.error(line(event, data)); }, // eslint-disable-line no-console
  };
}

module.exports = createLog;
