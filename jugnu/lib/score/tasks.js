'use strict';

/**
 * Marking one recording, by kind of task. Each function asks the model about the clip and answers
 * { numbers, rows, stopped, … }: `rows` is one verdict per item, `numbers` what a results page shows.
 *
 *   scoreGrid       letters or words, one clip of up to a minute: per item correct / wrong / not reached; the first-row
 *                   stop; attempted to the last item reached; correct per minute on the time used
 *   scorePassage    the story read for a minute: per printed word; attempted to the last word read; words correct per
 *                   minute
 *   scoreOral       spoken maths (reading numbers, sums in the head): one clip for the task, or one per item
 *   scoreQuestions  spoken answers to questions (about a story read or heard, or the sounds of a word): one clip per
 *                   asked question, or one clip for all, each marked against its accepted / rejected answers and rubric
 */

const { conf01, keysOf, oneDecimal } = require('./util');
const { bounded, limitOf, clipOf, call, sectionClips } = require('./calls');
const { gateOn, silent, echoed, MUTE, sttNote } = require('./gate');
const { timedRows, firstRowStopped, timedNumbers, clockPending, clockDetail, shownOf, ceilingDetail, firstPassOf, reachedOf, minuteOf, lastWordOf } = require('./timed');
const { lettersPrompt, wordsPrompt, questionsPrompt, oralPrompt, WORDS_SUBTASK, QUESTIONS_SCHEMA, LETTERS_SCHEMA } = require('./prompts');

// The letter gate's scope: letter SOUNDS and letter NAMES, by subtask name, never anything else with "letter" in it. A
// single spoken letter name often comes back from speech-to-text as no word at all, so names take the same
// voice-activity check as sounds; the letter-sounds prompt without expected answers stays letter sounds only.
const LETTER_SOUNDS_SUBTASK = 'letter_sound_identification';
const LETTER_GATE_SUBTASKS = new Set([LETTER_SOUNDS_SUBTASK, 'letter_name_identification']);

/** The task's clip; a repeating list with cards after its first pass: the recording up to the first pass's end only. */
async function gridClip(deps, row, cut) {
  if (cut == null || typeof deps.sliceOf !== 'function') return clipOf(deps, row.audio_r2_key);
  const clips = await bounded('clip', 2 * limitOf(deps, 'clip'), (signal) => deps.sliceOf(row.audio_r2_key, [{ from_s: 0, to_s: cut }], signal));
  return clips && clips[0] ? clips[0] : clipOf(deps, row.audio_r2_key);
}

async function scoreGrid(task, rec, row, resIn, deps, calls, grade, { letterGate = false, wordsC = false } = {}) {
  // a repeating list is marked on its first pass (each letter once); any other task on its result as it is
  const pass1 = firstPassOf(rec, resIn);
  const res = pass1.res;
  const grid = (rec.grid || []).map(String);
  const reached = reachedOf(task, res, grid.length);
  const items = shownOf(rec, grid, reached);
  // the `ceiling` switch on, a list run past its first items: the cells presented (reachedOf already left out a final
  // cell closed by the clock in under half a second)
  const presented = deps.ceiling === true && Number(rec.base_n) > 0 && reached != null ? Math.min(reached, items.length) : null;
  const perRow = Number(rec.per_row) || 10;
  const clip = await gridClip(deps, row, pass1.cut);
  const letters = /letter/.test(task.subtask || task.task);
  const LV = { c: 'correct', w: 'wrong', s: 'not_reached', n: 'not_reached' };
  let rows;
  // the `letterGate` switch on, letter sounds and letter names: a bare sound or a single letter name is often no word
  // to speech-to-text, so a voice-activity check replaces its word count; each item carries the check's numbers (and
  // the mute's reason) so the decision can be re-made from the stored marks
  const lettersVoice = letterGate === true && LETTER_GATE_SUBTASKS.has(task.subtask);
  const heard = {};
  const mute = await silent(deps, calls, clip, task.lang, heard, { vad: lettersVoice });
  const gate = lettersVoice ? {
    ...(Number.isFinite(Number(clip.durationSec)) ? { clip_s: oneDecimal(Number(clip.durationSec)) } : {}),
    ...(heard.vad ? { vad_voiced_ms: heard.vad.voiced_ms, vad_share: heard.vad.share, vad_floor_db: heard.vad.floor_db, vad_margin_db: heard.vad.margin_db, vad_pass: heard.vad.pass } : {}),
  } : null;
  // the `letterGate` switch on, every other grid task: a mute keeps its reason, the clip's length and the words heard
  const note = letterGate === true && !lettersVoice ? sttNote(heard, clip) : null;
  if (mute) rows = timedRows(items, () => (gate || note ? { ...MUTE, gate: { ...(gate || note), reason: mute } } : MUTE));
  else if (letters) {
    const json = await call(deps, calls, { prompt: lettersPrompt({ grade, lang: task.lang, items, perRow, sound: /sound/.test(task.subtask || task.task), answers: rec.answers || [], one: task.present === 'one_at_a_time', variantB: lettersVoice && task.subtask === LETTER_SOUNDS_SUBTASK }), schema: LETTERS_SCHEMA(), clip, job: 'child_test.sa_letters' });
    const by = new Map((json.items || []).map((it, j) => [Number(it.i) || j + 1, it]));
    // the model's own found:false overrides its marks; with the `letterGate` switch on, each item keeps the model's
    // verdict and what it heard, under its own reason ('found_false', beside 'duration' and 'no_voice' / 'no_words')
    const raw = (k) => { const it = by.get(k + 1) || {}; return { raw_verdict: LV[it.v] || 'not_reached', raw_heard: String(it.heard || '') }; };
    rows = gateOn(deps) && json.found === false ? timedRows(items, (k) => (letterGate === true ? { ...MUTE, gate: { ...(gate || note), reason: 'found_false', ...raw(k) } } : MUTE))
      : timedRows(items, (k) => { const it = by.get(k + 1) || {}; return { verdict: LV[it.v] || 'not_reached', heard: String(it.heard || ''), conf: conf01(it.conf), ...(gate ? { gate } : {}) }; }, { presented });
  } else if (wordsC === true && task.subtask === WORDS_SUBTASK) {
    // the `wordsPrompt` switch on: the words prompt, per-position answers; the same job label, with the prompt named
    const accepts = items.map((_, k) => ((rec.items || [])[k] || {}).accept);
    const json = await call(deps, calls, { prompt: wordsPrompt({ grade, lang: task.lang, items, accepts }), schema: LETTERS_SCHEMA(), clip, job: 'child_test.sa_words', name: 'words_c' });
    const by = new Map((json.items || []).map((it, j) => [Number(it.i) || j + 1, it]));
    rows = timedRows(items, (k) => { const it = by.get(k + 1) || {}; return { verdict: LV[it.v] || 'not_reached', heard: String(it.heard || ''), conf: conf01(it.conf) }; }, { presented });
  } else {
    rows = await storyRows(items, task.lang, clip, deps, calls, 'child_test.sa_words', { presented });
  }
  const stopped = (rec.stop || {}).type === 'first_row' && firstRowStopped(rows, Number(rec.stop.n) || perRow);
  const pending = clockPending(deps, res);
  const numbers = timedNumbers(rows, res, { stopped, attemptedTo: reached == null ? null : Math.min(reached, items.length), pending });
  return { numbers, rows, stopped, durationSec: clip.durationSec, ceiling: ceilingDetail(rec, rows, numbers, { stopped, pending, res }), ...(lettersVoice ? { letterGate: true } : {}), ...(pass1.detail ? { repeat: pass1.detail } : {}) };
}

/** Spoken maths (reading numbers, sums in the head, the one-minute quick sums): one clip for the task, or one per item. */
async function scoreOral(task, rec, row, res, deps, calls, { childOnlyAnswer = false, letterGate = false } = {}) {
  const list = rec.items || [];
  const reached = reachedOf(task, res, list.length);
  const items = shownOf(rec, list, reached);
  const LV = { c: 'correct', w: 'wrong', s: 'not_reached', n: 'not_reached' };
  const one = task.present === 'one_at_a_time';
  const got = new Map();
  const keys = keysOf(row);
  const section = await sectionClips(deps, row, res);
  const parts = section ? items.map((x, k) => ({ list: [x], at: [k], clip: section.get(x.id) })).filter((p) => p.clip)
    : keys.length ? items.map((x, k) => ({ list: [x], at: [k], key: (keys.find((y) => y.i === x.id) || {}).key })).filter((p) => p.key)
    : (row.audio_r2_key ? [{ list: items, at: items.map((_, k) => k), key: row.audio_r2_key }] : []);
  let durationSec = null;
  for (const p of parts) {
    const clip = p.clip || await clipOf(deps, p.key);
    durationSec = (durationSec || 0) + (clip.durationSec || 0);
    const heard = {};
    const mute = await silent(deps, calls, clip, task.lang, heard);
    // the `letterGate` switch on: an override keeps its reason, the clip's length, the words heard and the model's answer
    const note = letterGate === true ? sttNote(heard, clip) : null;
    if (mute) { p.at.forEach((k) => got.set(k, { mute: true, ...(note ? { gate: { ...note, reason: mute } } : {}) })); continue; }
    const json = await call(deps, calls, { prompt: oralPrompt({ lang: task.lang, task, items: p.list, one, childOnly: childOnlyAnswer === true }), schema: LETTERS_SCHEMA(), clip, job: 'child_test.sa_oral_maths' });
    const by = new Map((json.items || []).map((it, j) => [Number(it.i) || j + 1, it]));
    const none = gateOn(deps) && json.found === false;
    p.at.forEach((k, j) => {
      const it = by.get(j + 1) || {};
      got.set(k, none ? { mute: true, ...(note ? { gate: { ...note, reason: 'found_false', raw_verdict: LV[it.v] || 'not_reached', raw_heard: String(it.heard || '') } } : {}) } : it);
    });
  }
  const rows = timedRows(items.map((x) => String(x.show)), (k) => { const it = got.get(k) || {}; return it.mute ? (it.gate ? { ...MUTE, gate: it.gate } : MUTE) : { verdict: LV[it.v] || 'not_reached', heard: String(it.heard || ''), conf: conf01(it.conf) }; });
  rows.forEach((r, k) => { r.id = items[k].id; r.answer = items[k].answer; });
  const timed = Number(rec.time_limit_s) > 0;
  const attemptedTo = reached == null ? null : Math.min(reached, items.length);
  const pending = timed && clockPending(deps, res);
  const numbers = timed ? timedNumbers(rows, res, { stopped: false, attemptedTo, pending })
    : { correct: rows.filter((r) => r.verdict === 'correct').length, of: rows.length };
  const ceiling = timed ? ceilingDetail(rec, rows, numbers, { stopped: false, pending, res }) : null;
  return { numbers, rows, stopped: false, durationSec, section: Boolean(section), ceiling };
}

async function storyRows(tokens, lang, clip, deps, calls, job, { presented = null } = {}) {
  /* eslint-disable global-require */
  const prompts = require('../scoring/prompts');
  const { verdictsFrom } = require('../scoring/story');
  /* eslint-enable global-require */
  const json = await call(deps, calls, { prompt: prompts.STORY({ lang: lang === 'ur' ? 'urdu' : 'english', tokens }), schema: prompts.STORY_SCHEMA, clip, job });
  const v = verdictsFrom(json, tokens.length);
  const VV = { correct: 'correct', wrong: 'wrong', skipped: 'not_reached' };
  return timedRows(tokens, (k) => ({ verdict: VV[v[k]] || 'not_reached', heard: '', conf: null }), { presented });
}

async function scorePassage(task, rec, row, res, deps, calls, { letterGate = false, storyMinute = false } = {}) {
  const p = rec.passage || {};
  const tokens = Array.isArray(p.words) && p.words.length ? p.words.map((w) => String(w.target)) : String(p.text || '').split(/\s+/).filter(Boolean);
  const clip = await clipOf(deps, row.audio_r2_key);
  const heard = {};
  const mute = await silent(deps, calls, clip, task.lang, heard);
  // the `letterGate` switch on: a mute keeps its reason, the clip's length and the words heard
  const note = mute && letterGate === true ? { ...sttNote(heard, clip), reason: mute } : null;
  const rows = mute ? timedRows(tokens, () => (note ? { ...MUTE, gate: note } : MUTE))
    : await storyRows(tokens, task.lang, clip, deps, calls, 'child_test.sa_story');
  // the last word read is tapped on the phone; words after it were not attempted
  const tapped = res && Number.isInteger(res.last_word_index) ? Math.min(tokens.length, res.last_word_index + 1) : null;
  const line1 = (p.lines || [])[0];
  const stopped = (rec.stop || {}).type === 'first_line' && line1 ? firstRowStopped(rows, line1.to - line1.from + 1) : false;
  // the tap is only the check when the result says who confirmed the last word (a coach-led test: last_word_how), or
  // when the last word is to come from the recording (the `coachLastWord` switch, or a test with no last-word step:
  // last_word_skipped): then the recording gives the last word
  const fromRecording = deps.lastWordFromRecording === true || (res && res.last_word_skipped === true);
  const tapper = res && typeof res.last_word_how === 'string' ? 'coach' : fromRecording ? 'child' : null;
  const lastWord = tapper ? lastWordOf(rows, tapped, p.lines, tapper) : null;
  const attemptedTo = lastWord ? lastWord.attempted : tapped;
  const pending = clockPending(deps, res);
  let numbers = timedNumbers(rows, res, { stopped, attemptedTo, pending });
  const minute = storyMinute === true ? minuteOf(numbers, res, p.lines, tokens.length, { stopped, pending }) : null;
  // a run that used the whole time already has the minute: its clock stands, exactly as before
  if (minute === 'full_60' && res.stop_reason !== 'time_up') numbers = timedNumbers(rows, res, { stopped, attemptedTo, pending, fullMinute: true });
  const clock = clockDetail(pending, res);
  return { numbers, rows, stopped, durationSec: clip.durationSec, tapped, lastWord, ceiling: minute ? { ...(clock || {}), minute } : clock };
}

async function scoreQuestions(task, rec, row, res, deps, calls, { noEchoUr = false, letterGate = false } = {}) {
  // the `noEchoUr` switch on, an Urdu task: no echo check (the prompt asks the model to judge a repeated question)
  const noEcho = noEchoUr === true && task.lang === 'ur';
  const echo = (q, g, text) => !noEcho && echoed(q, g, text);
  // a mute (the `letterGate` switch on) or an echo zero (the `noEchoUr` switch on) keeps what was overridden
  const muteNote = (why, stt, clip) => (letterGate === true ? { gate: { ...sttNote(stt, clip), reason: why } } : {});
  const echoNote = (g, stt, clip) => (noEchoUr === true ? { gate: { raw_verdict: g.verdict, raw_heard: String(g.answer || ''), ...sttNote(stt, clip, { text: true }) } } : {});
  const all = rec.questions || [];
  const asked = res && Array.isArray(res.asked) && res.asked.length ? res.asked : all.map((q) => q.id);
  const qs = asked.map((id) => all.find((q) => q.id === id)).filter(Boolean);
  const passage = (rec.passage && rec.passage.text) || null;
  const marked = new Map();
  const keys = keysOf(row);
  const section = await sectionClips(deps, row, res);
  if (section || keys.length) {
    for (const q of qs) {
      const k = section ? null : keys.find((x) => x.i === q.id);
      if (!(section ? section.has(q.id) : k)) continue; // no clip (or stretch) for this question: no answer heard
      const clip = section ? section.get(q.id) : await clipOf(deps, k.key);
      const stt = {};
      const why = await silent(deps, calls, clip, task.lang, stt);
      if (why) { marked.set(q.id, { mute: true, ...muteNote(why, stt, clip) }); continue; }
      const json = await call(deps, calls, { prompt: questionsPrompt({ lang: task.lang, task, questions: [q], passage, single: false, noEcho }), schema: QUESTIONS_SCHEMA, clip, job: 'child_test.sa_questions' });
      const got = (json.questions || [])[0];
      if (got) marked.set(q.id, echo(q, got, stt.text) ? { mute: true, echo: true, ...echoNote(got, stt, clip) } : got);
    }
  } else if (row.audio_r2_key) {
    const clip = await clipOf(deps, row.audio_r2_key);
    const stt = {};
    const why = await silent(deps, calls, clip, task.lang, stt);
    if (why) qs.forEach((q) => marked.set(q.id, { mute: true, ...muteNote(why, stt, clip) }));
    else {
      const json = await call(deps, calls, { prompt: questionsPrompt({ lang: task.lang, task, questions: qs, passage, single: true, noEcho }), schema: QUESTIONS_SCHEMA, clip, job: 'child_test.sa_questions' });
      for (const g of json.questions || []) {
        const q = qs.find((x) => x.id === g.id);
        marked.set(g.id, q && echo(q, g, stt.text) ? { mute: true, echo: true, ...echoNote(g, stt, clip) } : g);
      }
    }
  }
  const rows = qs.map((q, k) => {
    const g = marked.get(q.id);
    const clip = keys.some((x) => x.i === q.id) || Boolean(row.audio_r2_key);
    if (g && g.mute) return { i: k + 1, id: q.id, verdict: 'no_answer', heard: '', conf: 0, no_speech: true, clip, ...(g.echo ? { echo: true } : {}), ...(g.gate || {}) };
    return { i: k + 1, id: q.id, verdict: g ? g.verdict : 'no_answer', heard: g ? String(g.answer || '') : '', conf: g ? conf01(g.confidence) : null, clip };
  });
  return { numbers: { correct: rows.filter((r) => r.verdict === 'correct').length, of: rows.length }, rows, stopped: false, section: Boolean(section) };
}

module.exports = { LETTER_SOUNDS_SUBTASK, LETTER_GATE_SUBTASKS, gridClip, scoreGrid, scoreOral, storyRows, scorePassage, scoreQuestions };
