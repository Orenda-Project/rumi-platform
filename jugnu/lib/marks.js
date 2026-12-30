'use strict';

/**
 * The marks the phone gives a task it can mark itself: one where the child taps an answer or types a number. Spoken
 * tasks have no phone marks; their recording is marked later (score/).
 */

// The name stored beside phone marks, saying which marker wrote them.
const PHONE_SCORER = 'tap-v1';

const twoDecimals = (n) => Math.round(n * 100) / 100;
const num = (n) => (Number.isFinite(n) ? n : null);

/** The phone's marks: tap (with the correction for guessing) or keypad; null for anything else. */
function phoneMarks(r) {
  if (r.mode === 'tap') {
    const n = num(r.options_n);
    const right = Number(r.correct) || 0;
    const wrong = Number(r.incorrect) || 0;
    return {
      tap_correct: num(r.correct),
      tap_attempted: num(r.attempted),
      options_n: n,
      chance_corrected: n > 1 ? twoDecimals(Math.max(0, right - wrong / (n - 1))) : null,
      items_per_min: num(r.per_minute),
      stop_reason: r.stop_reason || null,
    };
  }
  if (r.mode === 'keypad' || r.mode === 'keyboard') {
    return { keypad_correct: num(r.correct), keypad_attempted: num(r.attempted), items_per_min: num(r.per_minute), stop_reason: r.stop_reason || null };
  }
  return null;
}

module.exports = { PHONE_SCORER, phoneMarks };
