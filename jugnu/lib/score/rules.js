'use strict';

/**
 * The early-stop rules of an early-grade reading and maths test, applied when a recording is marked (the `stopRules`
 * switch), and the reading floor for the story's tapped questions (the `mcqFloor` switch):
 *
 *   first row       a long letter or word list with nothing right in its first row (10 letters, 5 words) is stopped: 0
 *   comprehension   the questions after a story are counted only if the story was read: not stopped on its first line,
 *                   and at least 10 words attempted. Otherwise they are "not reached": 0, flagged, no model call
 *   multiplication  times tables are counted only after at least one right adding or taking-away answer
 *
 * A gated task keeps what was heard (raw verdicts), so the rule can be read back from the stored marks.
 */

const { phoneMarks } = require('../marks');
const { resultOf } = require('./util');

const VERSION = 'sa-marks-v1';   // written on every set of marks the marker makes

/**
 * The story a questions task follows: ur.story_comp_w3 → ur.story_w3, ur.story_comp → ur.story; the tapped questions
 * follow it too (ur.story_mcq_w3 → ur.story_w3).
 */
const passageOf = (block) => String(block || '').replace(/_(comp|mcq)/, '');
/** The story's questions answered by tapping one of four (a task the phone counts). */
const isMcq = (block) => /_mcq/.test(String(block || ''));

/**
 * The first-row rule for a letters / words grid that carries no stop of its own, only when the grid is longer than the
 * row (10 letters / 5 words). A short list (5 letters, 4 or 5 words) is always finished, so a 0 there is "all wrong",
 * not "stopped early"; timed maths has no stop rule.
 */
function withFirstRow(task, rec) {
  if (task.kind !== 'grid' || (rec.stop || {}).type || !Array.isArray(rec.grid) || !rec.grid.length) return rec;
  if (!/^(ur|en)\./.test(String(task.task || ''))) return rec;
  const row = /letter/.test(task.subtask || task.task) ? 10 : 5;
  if (rec.grid.length <= row) return rec;
  return { ...rec, stop: { type: 'first_row', n: row } };
}

// the comprehension gate: the questions count only if the story was read to at least this many words
const COMP_MIN_WORDS = 10;
const SUMS = ['ma.add2i', 'ma.sub2i'];
const MUL = 'ma.mul2i';

/**
 * Questions after a story that failed the gate (stopped on its first line, or fewer than 10 words attempted): not
 * asked in a face-to-face test, so not reached, 0, flagged with why.
 */
function notReached(rec, res, why = 'first_line') {
  const all = rec.questions || [];
  const asked = res && Array.isArray(res.asked) && res.asked.length ? res.asked : all.map((q) => q.id);
  const qs = asked.map((id) => all.find((q) => q.id === id)).filter(Boolean);
  const rows = qs.map((q, k) => ({ i: k + 1, id: q.id, verdict: 'not_reached', heard: '', conf: null, stop_rule: true }));
  return { numbers: { correct: 0, of: rows.length }, rows, stopped: true, stopDetail: 'comprehension', why, asked: 0 };
}

/** A story that fails the comprehension gate: why, or null when the questions count. */
function compGate(passage) {
  if (!passage) return null;
  if (passage.stopped) return 'first_line';
  return Number.isFinite(passage.attempted) && passage.attempted < COMP_MIN_WORDS ? 'under_10_words' : null;
}

/** Times tables after no right adding / taking-away answer: the raw marks stay in detail; the score is 0, each item not reached. */
function gateMul(out) {
  const raw = { ...out.numbers };
  const rows = out.rows.map((r) => ({ ...r, raw_verdict: r.verdict, verdict: 'not_reached', stop_rule: true, gated: true }));
  return { ...out, numbers: { ...out.numbers, correct: 0 }, rows, stopDetail: 'multiplication', gated: true, raw };
}

/**
 * The story's questions answered by tapping take the spoken questions' reading floor. Their marks are the phone's
 * count (lib/marks.js phoneMarks), written here once the story's marks are known so the gate can be applied:
 *   gated (compGate: 'first_line' | 'under_10_words'): not reached, 0 of the questions, as the spoken questions; the
 *     phone's answers kept whole in detail.raw and per question in raw_verdict ('correct' | 'wrong')
 *   passed: the phone's marks stand, with gate_checked: true and stop_why: null (checked, not gated)
 *   no story marks (none recorded, or failed for good): the phone's marks stand, gate_checked: false
 *   unrated (too few questions presented): the phone's marks, never gated (an unrated part is absent from the ladder)
 */
function mcqMarks(row, session) {
  const res = resultOf(row) || {};
  const phone = phoneMarks({ ...res, mode: 'tap' });
  const answers = (row.responses || []).filter((x) => x && x.kind === 'answer').map(({ kind, ...a }) => a); // eslint-disable-line no-unused-vars
  const ofAll = Number.isFinite(res.of_all) ? res.of_all : null;
  const of = ofAll === null ? null : Math.max(0, ofAll - (Number(res.unavailable) || 0));
  const asked = Array.isArray(res.asked) ? res.asked.filter((q) => typeof q === 'string') : [];
  const base = { version: VERSION, task: row.block };
  if (res.unrated === true) return { ...base, ...phone, detail: { kind: 'mcq', unrated: true, of_all: ofAll } };
  const passage = session.passages ? session.passages.get(passageOf(row.block)) : null;
  const known = Boolean(passage) && !passage.pending;
  const why = known ? compGate(passage) : null;
  if (!why) {
    return { ...base, correct: phone.tap_correct, of, ...phone, detail: { kind: 'mcq', stopped_by_rule: false, gate_checked: known, stop_why: null, of_all: ofAll, of_asked: asked.length } };
  }
  const verdictOf = (id) => { const a = answers.find((x) => x.item_id === id); return a ? (a.ok === true ? 'correct' : 'wrong') : null; };
  return {
    ...base,
    correct: 0,
    of,
    tap_correct: 0,
    tap_attempted: phone.tap_attempted,
    options_n: phone.options_n,
    chance_corrected: phone.chance_corrected === null ? null : 0,
    stop_reason: phone.stop_reason,
    detail: {
      kind: 'mcq',
      stopped_by_rule: true,
      stop_detail: 'comprehension',
      stop_why: why,
      gated: true,
      of_all: ofAll,
      of_asked: 0,
      items: asked.map((id, k) => ({ i: k + 1, id, verdict: 'not_reached', heard: '', conf: null, stop_rule: true, gated: true, raw_verdict: verdictOf(id) })),
      raw: { tap_correct: phone.tap_correct, tap_attempted: phone.tap_attempted, answers },
    },
  };
}

module.exports = { VERSION, passageOf, isMcq, withFirstRow, COMP_MIN_WORDS, SUMS, MUL, notReached, compGate, gateMul, mcqMarks };
