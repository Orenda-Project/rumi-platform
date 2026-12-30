'use strict';
/**
 * The story's comprehension scored two ways (the `storyReadOn` switch), from rows already marked. Pure: it reads the
 * marks the scorer wrote and the phone's test file, and writes nothing, so a session marked before the switch was on
 * has both scores too.
 *
 *   EGRA (the standard score): only the questions about the text the child read in the FIRST MINUTE count. The words
 *     read in the first minute are the story's marks' `attempted` (the scorer hears the minute's recording; when the
 *     child may read on, the recorder still stops at 60 s). A question is about that text when its gate is within
 *     those words: a question's gate.min_words <= words read, else its needs_line <= the line the last word read is on
 *     (the same rule the phone gates its questions with). A story stopped on its first line reached none.
 *   all questions: the plain score, the questions' own marks.
 *
 * egraOf({ comp, passage, battery }) → { correct, of, reached, words, all: { correct, of } } | null
 *   comp     the questions' row (spoken: marks.detail.items[].verdict; tapped: the phone's answers' ok)
 *   passage  the story's row (the task the questions depend on)
 *   battery  the test file the session ran (tasks with their gates and line tables)
 *   correct  the right answers among the questions reached; of: the questions scored (as the plain score); reached: how
 *            many of them the first minute's reading reached; words: the words read in the first minute
 * null when it cannot be known yet: either row not scored, or a task the battery does not have.
 * A gated row (the reading floor, comprehension stop: no answer credited) counts nothing in either score.
 */

const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

/** Every question the task (and its rotation variants) can ask, by id. */
function questionsOf(task) {
  const out = new Map();
  for (const q of task.items || []) if (q && q.id) out.set(q.id, q);
  for (const v of task.variants || []) for (const q of (v && v.items) || []) if (q && q.id && !out.has(q.id)) out.set(q.id, q);
  return out;
}

/** The story's line table ({ n, from, to }, 0-based word ranges): the variant the scorer marked, else its own. */
function linesOf(story, variant) {
  const v = variant ? (story.variants || []).find((x) => x && x.id === variant) : null;
  const p = (v && v.passage) || story.passage || {};
  return Array.isArray(p.lines) ? p.lines : [];
}

/** The line (1-based n) the `words`-th word is on; past the table, its last line; without a table, 10 words a line. */
function lineOf(lines, words) {
  if (!(words > 0)) return 0;
  const at = lines.find((l) => words - 1 >= l.from && words - 1 <= l.to);
  if (at) return Number.isInteger(at.n) ? at.n : lines.indexOf(at) + 1;
  if (lines.length && words - 1 > lines[lines.length - 1].to) { const last = lines[lines.length - 1]; return Number.isInteger(last.n) ? last.n : lines.length; }
  return Math.ceil(words / 10);
}

/** The question is about text read within `words` (its line `line`). */
function within(q, words, line) {
  if (!(words > 0)) return false;
  if (q.gate && typeof q.gate.min_words === 'number') return words >= q.gate.min_words;
  return q.needs_line == null || q.needs_line <= line;
}

const resultOf = (row) => (Array.isArray(row.responses) && row.responses.find((x) => x && x.kind === 'result')) || {};

/** The questions scored and whether each was right: [{ id, right }]. */
function verdictsOf(comp, marks) {
  const d = marks.detail || {};
  const gated = d.gated === true || d.stop_detail === 'comprehension';
  if (d.kind === 'mcq' || (comp.response_mode || resultOf(comp).mode) === 'tap') {
    const res = resultOf(comp);
    const answers = (comp.responses || []).filter((x) => x && x.kind === 'answer' && typeof x.item_id === 'string');
    const ids = Array.isArray(res.asked) && res.asked.length ? res.asked.filter((q) => typeof q === 'string') : [...new Set(answers.map((a) => a.item_id))];
    const rightOf = (id) => { const a = answers.filter((x) => x.item_id === id).pop(); return Boolean(a && a.ok === true); };
    return ids.map((id) => ({ id, right: !gated && rightOf(id) }));
  }
  return (Array.isArray(d.items) ? d.items : []).filter((x) => x && typeof x.id === 'string').map((x) => ({ id: x.id, right: !gated && x.verdict === 'correct' }));
}

function egraOf({ comp, passage, battery } = {}) {
  if (!comp || !passage || !battery || !Array.isArray(battery.tasks)) return null;
  const task = battery.tasks.find((t) => t && t.id === comp.block);
  const storyId = task && task.depends_on && task.depends_on.task;
  const story = storyId ? battery.tasks.find((t) => t && t.id === storyId) : null;
  if (!story || story.kind !== 'passage' || passage.block !== storyId) return null;
  const pm = passage.ai_marks;
  const cm = comp.ai_marks;
  if (!pm || !cm || num(pm.attempted) === null || num(cm.of) === null || num(cm.correct) === null) return null;
  const pd = pm.detail || {};
  const words = pd.stopped_by_rule === true ? 0 : Math.max(0, pm.attempted);
  const line = lineOf(linesOf(story, pd.variant || null), words);
  const qs = questionsOf(task);
  const scored = verdictsOf(comp, cm);
  if (scored.some((x) => !qs.has(x.id))) return null; // a question this battery does not know: never a guess
  const reachedQs = scored.filter((x) => within(qs.get(x.id), words, line));
  return {
    correct: reachedQs.filter((x) => x.right).length,
    of: cm.of,
    reached: reachedQs.length,
    words,
    all: { correct: cm.correct, of: cm.of },
  };
}

module.exports = { egraOf, lineOf };
