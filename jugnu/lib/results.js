'use strict';

/**
 * What a results page reads for one session. Read only: nothing here writes.
 *
 *   shapeTask(row)            one task's row as a person reads it: the phone's count for a tap or keypad task, the
 *                             recording's state for a spoken one, and its numbers once it is marked
 *   shapeResults(session, …)  the header and one entry per task, in the order the child took them, with the level per
 *                             subject (the `level` switch) and the story's questions scored two ways (`storyReadOn`)
 *   createResults(…)          results(sessionId): the above, plus the child, which tasks have a recording to play back,
 *                             and where the marking stands
 *
 * What leaves here never holds a recording's key or a path on this computer.
 */

const { levelsOf } = require('./level');
const { egraOf } = require('./egra-comp');
const { titleFor: letterListTitle } = require('./letter-lists');
const { audioWaiting } = require('./store');

const LANGS = ['ur', 'en'];
const TASK_RE = /^[a-z]{2}\.[a-z0-9_]{1,40}$/;

const numOrNull = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
const hasRecording = (r) => Boolean(r.audio_r2_key || (Array.isArray(r.audio_r2_keys) && r.audio_r2_keys.length));
const resultOf = (r) => (Array.isArray(r.responses) && r.responses.find((x) => x && x.kind === 'result')) || {};

/** A marked recording's numbers only (never what was heard, a name or a key). */
function numbersOf(marks) {
  const out = {};
  for (const [k, v] of Object.entries(marks || {})) if (numOrNull(v) !== null) out[k] = v;
  return out;
}

/**
 * With the stop rules, the reason a marked task names on a results page: questions not asked after the story (or, when
 * they were asked and recorded, voided because the recording shows the reading stopped early; when they were tapped,
 * not counted: the taps are kept but none is credited), times tables not asked after no right adding or taking-away
 * answer, else stopped early by the reading or the maths rule; null when none.
 */
function ruleStop(r, m) {
  const d = (m && m.detail) || {};
  const block = r.block;
  // tapped questions under the reading floor: the phone asked them and the taps are kept, but none is credited
  const tapped = (r.response_mode || resultOf(r).mode) === 'tap';
  if (d.stop_detail === 'comprehension') return hasRecording(r) ? 'comprehension_voided' : tapped ? 'comprehension_not_counted' : 'comprehension_not_asked';
  if (d.stop_detail === 'multiplication') return 'multiplication_not_asked';
  if (d.stopped_by_rule !== true) return null;
  return String(block || '').startsWith('ma.') ? 'stopped_by_rule_egma' : 'stopped_by_rule';
}

/** Why a reading task stopped early: its first row (a grid) or its first line (a story). */
function whyOf(m) {
  const d = (m && m.detail) || {};
  if (d.stopped_by_rule !== true || d.stop_detail) return null;
  return d.kind === 'grid' ? 'first_row' : d.kind === 'passage' ? 'first_line' : null;
}

/**
 * One task's row as a person reads it: the phone's count for tap / keypad, the recording's state for a spoken task.
 * With the stop rules (`stops`), a task the marker stopped by a rule says so in place of the phone's reason.
 */
function shapeTask(r, stops = false, mcqFloor = false) {
  const m = r.ai_marks || null;
  const res = resultOf(r);
  const mode = r.response_mode || (typeof res.mode === 'string' ? res.mode : null);
  // the reading floor: the story's tapped questions are shown as the spoken questions are until the marker has
  // applied their story's gate (marked later, no count); once applied, a gated one names the comprehension stop
  const floor = mcqFloor && mode === 'tap' && MCQ_RE.test(String(r.block || '')) && !(res.unrated === true || (m && m.unrated === true));
  if (floor && mcqParked(r)) {
    const stop0 = typeof res.stop_reason === 'string' ? res.stop_reason : '';
    return { ...shapeTask(r, stops), correct: null, chanceCorrected: null, itemsPerMin: null, stopReason: stop0 || null, recording: 'scored_later', score: null };
  }
  if (floor && m) {
    const out = shapeTask(r, stops);
    const rule = ruleStop(r, m);
    return rule ? { ...out, stopReason: rule } : out;
  }
  const spoken = mode === 'record' || mode === 'oral';
  const keypad = mode === 'keypad' || mode === 'keyboard';
  const tap = mode === 'tap';
  const pick = (markKey, resultKey) => numOrNull(m && m[markKey]) ?? numOrNull(res[resultKey]);
  // A spoken task without marks is "kept, marked later", never a 0. Only a task that cannot have a recording
  // (skipped, no microphone) is 'none'.
  const stop = (m && typeof m.stop_reason === 'string' && m.stop_reason) || (typeof res.stop_reason === 'string' ? res.stop_reason : '');
  const noRecording = !hasRecording(r) && (stop.startsWith('skipped_') || stop === 'mic_unavailable' || res.audio === 'not_kept');
  const scored = spoken && m && r.ai_status === 'scored' && Object.keys(numbersOf(m)).length > 0;
  let recording = 'none';
  if (scored) recording = 'scored';
  else if (spoken && !noRecording) recording = 'scored_later';
  return {
    taskId: r.block,
    mode,
    attempted: tap ? pick('tap_attempted', 'attempted') : keypad ? pick('keypad_attempted', 'attempted') : numOrNull(res.attempted),
    correct: tap ? pick('tap_correct', 'correct') : keypad ? pick('keypad_correct', 'correct') : (spoken ? null : numOrNull(res.correct)),
    optionsN: tap ? pick('options_n', 'options_n') : null,
    chanceCorrected: tap ? numOrNull(m && m.chance_corrected) : null,
    itemsPerMin: spoken ? null : pick('items_per_min', 'per_minute'),
    stopReason: (stops && ruleStop(r, m)) || stop || null,
    ...(stops && whyOf(m) ? { stopWhy: whyOf(m) } : {}),
    recording,
    score: recording === 'scored' ? numbersOf(m) : null,
    // the marker heard another person in the recording (the second-voice flag): a results page caveats the score
    ...(recording === 'scored' && m.detail && m.detail.second_voice === true ? { secondVoice: true } : {}),
    // a timed list run past its first items: the marker reports those first items too, shown beside the rate
    ...(recording === 'scored' && m.detail && typeof m.detail.of_base === 'number' && typeof m.detail.correct_base === 'number'
      ? { firstN: { correct: m.detail.correct_base, of: m.detail.of_base } } : {}),
    // a listen-and-tap task or tapped questions: too few items heard to rate, how many were heard, and the questions
    // the reading gate allowed. Tap only: spoken questions keep `asked` in their result, and their row stays as it was.
    ...(tap && ((m && m.unrated === true) || res.unrated === true) ? { unrated: true } : {}),
    // why it is unrated when the cause is not too few heard: 'ended' = the coach ended it early
    ...(tap && res.unrated === true && res.unrated_why === 'ended' ? { unratedWhy: 'ended' } : {}),
    ...(tap && typeof res.presented === 'number' ? { presented: res.presented } : {}),
    ...(tap && typeof res.unavailable === 'number' ? { unavailable: res.unavailable } : {}),
    // the questions of the version the phone served, before lost clips (the share's denominator)
    ...(tap && typeof res.of_all === 'number' ? { ofAll: res.of_all } : {}),
    ...(tap && Array.isArray(res.asked) ? { asked: res.asked.filter((q) => typeof q === 'string') } : {}),
    // taps made before the prompt's sound ended, over the answers the phone timed (tap_ms)
    ...(tap ? tapBeforeOf(res) : {}),
  };
}

// The story's questions answered by tapping one of four, and whether the row is parked for its reading floor (no marks
// yet; parked or being marked). A row that arrived before the floor was switched on keeps the phone's marks.
const MCQ_RE = /\.story_mcq_w3$/;
function mcqParked(r) {
  const reason = String(r.ai_reason || '');
  return !r.ai_marks && reason.startsWith('final:sa_') && !reason.startsWith('final:sa_score_failed:');
}

/**
 * { tapBeforeSound: { n, of } } when some answer carries a numeric tap_ms; else nothing. n counts the taps made before
 * the prompt's sound: an answer's pre_taps (taps logged and never scored, the item staying open) summed, plus an
 * answer itself flagged tap_before_sound. of = the answered items the phone timed, so n can exceed of when a child
 * taps early more than once.
 */
function tapBeforeOf(res) {
  const timed = (Array.isArray(res.answers) ? res.answers : []).filter((a) => a && typeof a.tap_ms === 'number');
  if (!timed.length) return {};
  const pre = (a) => (Number.isInteger(a.pre_taps) && a.pre_taps > 0 ? a.pre_taps : 0) + (a.tap_before_sound === true ? 1 : 0);
  return { tapBeforeSound: { n: timed.reduce((sum, a) => sum + pre(a), 0), of: timed.length } };
}

const byWhen = (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.block).localeCompare(String(b.block));

/**
 * Each story question task's two scores (lib/egra-comp.js), by task: the standard score (the questions about the text
 * read in the first minute) beside the plain one. Only where both the questions and their story are marked; computed
 * on read, nothing is written.
 */
function egraTasks(session, blocks, lang, egra) {
  const out = new Map();
  const battery = egra.batteryOf(session, lang === 'en' ? 'en' : 'ur');
  if (!battery || !Array.isArray(battery.tasks)) return out;
  const byBlock = new Map(blocks.map((r) => [r.block, r]));
  for (const r of blocks) {
    const t = battery.tasks.find((x) => x && x.id === r.block);
    const story = t && t.depends_on && t.depends_on.task;
    if (!story || !byBlock.has(story)) continue;
    const e = egraOf({ comp: r, passage: byBlock.get(story), battery });
    if (e) out.set(r.block, e);
  }
  return out;
}

/**
 * The header (grade, form, block, status, times, language) and one entry per task, in the order the child took them.
 * Never the child's name and never a recording's key. `titleOf(taskId)` gives a task's own name ({ en, ur }) from the
 * test file, so a page never heads a card with a code.
 */
function shapeResults(session, rowsIn, titleOf, stops = false, level = null, mcqFloor = false, egra = null) {
  const blocks = (rowsIn || []).filter((r) => TASK_RE.test(String(r.block || ''))).sort(byWhen);
  const lang = (blocks.find((r) => LANGS.includes(r.lang)) || {}).lang || null;
  const egras = egra ? egraTasks(session, blocks, lang, egra) : null;
  return {
    status: 'ok',
    session: {
      id: session.id,
      grade: session.grade,
      form: session.form,
      block: (session.device && session.device.block) || null,
      status: session.status,
      startedAt: session.started_at || null,
      endedAt: session.finished_at || session.client_finished_at || null,
      lang,
    },
    tasks: blocks.map((r) => {
      const t = { ...shapeTask(r, stops, mcqFloor), title: titleOf(r.block) };
      // the `storyReadOn` switch: the story's questions scored two ways, last, so the rest of the row is as before
      const e = egras && egras.get(r.block);
      return e ? { ...t, egra: e } : t;
    }),
    // the `level` switch: per subject, where the child reached, the level and why it stopped
    ...(level ? { levels: levelsOf(blocks, (session.device || {}).events, { itemsOf: level.itemsOf(session), titleOf, ...(mcqFloor ? { mcqFloor: true } : {}) }) } : {}),
  };
}

function createResults({ store, batteries, switches, scorer } = {}) {
  /** A task's own name from the session's test file; the whole-alphabet letter lists have theirs in lib/letter-lists.js. */
  function titlesOf(session) {
    const cache = new Map();
    const tasksIn = (lang) => { if (!cache.has(lang)) cache.set(lang, ((batteries.phoneBattery(session.grade, session.form, lang) || {}).tasks) || []); return cache.get(lang); };
    return (taskId) => {
      const t = tasksIn(session.lang === 'ur' ? 'ur' : 'en').find((x) => x && x.id === taskId);
      return t && t.title && typeof t.title === 'object' ? { en: t.title.en || null, ur: t.title.ur || null } : letterListTitle(taskId);
    };
  }

  /**
   * The level lines' reader (the `level` switch; else null). Each part's item count is the test file's: a list that
   * can go on past its first items counts those first items only. The marker's own count wins where there is one.
   */
  function levelReader(on) {
    if (on.level !== true) return null;
    return {
      itemsOf: (session) => {
        const b = batteries.phoneBattery(session.grade, session.form, 'ur');
        const counts = new Map(((b && Array.isArray(b.tasks)) ? b.tasks : []).filter((t) => t && t.id).map((t) => [t.id, Array.isArray(t.items) ? (Number(t.base_n) > 0 ? Number(t.base_n) : t.items.filter((x) => !(x && x.ext)).length) : null]));
        return (taskId) => counts.get(taskId) ?? null;
      },
    };
  }

  /** The reader of the story's comprehension two ways (the `storyReadOn` switch; else null): the test file each session ran. */
  function egraReader(on) {
    if (on.storyReadOn === false) return null;
    return { batteryOf: (session, lang) => batteries.phoneBattery(session.grade, session.form, lang) };
  }

  /** The flat numbers of one task, whoever marked it, for a table or an export. */
  function summaryOf(t) {
    const s = t.score || null;
    const phone = t.mode === 'tap' || t.mode === 'keypad' || t.mode === 'keyboard';
    return {
      marked_by: s ? 'model' : (phone && t.correct !== null ? 'phone' : null),
      attempted: s && s.attempted != null ? s.attempted : t.attempted,
      correct: s ? (s.correct ?? null) : t.correct,
      of: s && s.of != null ? s.of : null,
      per_minute: s ? (s.per_minute ?? null) : t.itemsPerMin,
      stopped: t.stopReason,
    };
  }

  /** Which tasks have a recording: { taskId: [{ itemId }] } (itemId null: one recording for the whole task). */
  function recordingsOf(rows) {
    const out = {};
    for (const r of rows) {
      const list = [];
      if (r.audio_r2_key) list.push({ itemId: null });
      for (const k of Array.isArray(r.audio_r2_keys) ? r.audio_r2_keys : []) if (k && k.key && typeof k.i === 'string') list.push({ itemId: k.i });
      if (list.length) out[r.block] = list;
    }
    return out;
  }

  /**
   * Where the marking stands. Per task that needs the model: 'done', 'scoring' (claimed, being marked), 'waiting'
   * (in line, or its recording has not arrived), 'failed' (with the reason), or 'off' (it could be marked, but there is
   * no key or no ffmpeg). The session's state is the first of off, scoring, waiting, failed, done that any task has.
   */
  function scoringOf(sessionId, rows) {
    const st = scorer.status();
    const offWhy = st.off ? 'switched_off' : st.missing.join(',');
    const tasks = {};
    for (const r of rows) {
      let s = scorer.stateOf(r);
      if (!s && audioWaiting(r)) s = { state: 'waiting', why: 'recording_not_uploaded' };
      if (!s) continue;
      if (s.state === 'waiting' && s.why !== 'recording_not_uploaded' && !st.ready) s = { state: 'off', why: offWhy };
      tasks[r.block] = s;
    }
    const all = Object.values(tasks);
    const has = (state) => all.some((s) => s.state === state);
    let state = 'done';
    let why = null;
    if (has('off')) { state = 'off'; why = offWhy; }
    else if (has('scoring') || (scorer.busy(sessionId) && all.some((s) => s.state === 'waiting' && s.why !== 'recording_not_uploaded'))) state = 'scoring';
    else if (has('waiting')) { state = 'waiting'; why = (all.find((s) => s.state === 'waiting' && s.why) || {}).why || 'queued'; }
    else if (has('failed')) { state = 'failed'; why = [...new Set(all.filter((s) => s.state === 'failed').map((s) => s.why))].join(','); }
    return { state, why, missing: st.missing, model: st.model, tasks };
  }

  function results(sessionId, { detail = false } = {}) {
    const session = store.getSession(sessionId);
    if (!session) return { status: 'not_found' };
    const on = switches();
    const rows = store.listRows(sessionId).filter((r) => TASK_RE.test(String(r.block || '')));
    const shaped = shapeResults(session, rows, titlesOf(session), on.stopRules === true, levelReader(on), on.mcqFloor === true, egraReader(on));
    const byBlock = new Map(rows.map((r) => [r.block, r]));
    return {
      ...shaped,
      tasks: shaped.tasks.map((t) => {
        const items = detail && byBlock.get(t.taskId).ai_marks && byBlock.get(t.taskId).ai_marks.detail ? byBlock.get(t.taskId).ai_marks.detail.items : null;
        return { ...t, id: t.taskId, summary: summaryOf(t), ...(Array.isArray(items) ? { items } : {}) };
      }),
      child: { first_name: (session.child && session.child.first_name) || null, grade: session.grade },
      lang: session.lang || null,
      mode: session.mode || null,
      recordings: recordingsOf(rows),
      scoring: scoringOf(sessionId, rows),
    };
  }

  return { results, shapeTask, shapeResults };
}

module.exports = createResults;
Object.assign(module.exports, { shapeTask, shapeResults, numbersOf, ruleStop, whyOf, tapBeforeOf });
