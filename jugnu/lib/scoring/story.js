'use strict';

/**
 * A story reply as one verdict per printed word ('correct' | 'wrong' | 'skipped'), in order. A word the model left out,
 * or gave a verdict that is not one of the three, is 'skipped'.
 */
function verdictsFrom(json, n) {
  const out = new Array(n).fill('skipped');
  for (const w of (json && json.words) || []) {
    const i = Number(w.i) - 1;
    if (i >= 0 && i < n && ['correct', 'wrong', 'skipped'].includes(w.v)) out[i] = w.v;
  }
  return out;
}

module.exports = { verdictsFrom };
