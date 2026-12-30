'use strict';

/**
 * One task's row → its marks.
 *
 *   scoreRow(row, session, deps)   never throws: { ok: true, marks } | { ok: false, reason, retry }
 *   ready(row, session, nowMs)     may this row be marked yet? (some rows wait: see below)
 *
 * `row` is a task's row as the store keeps it (lib/store.js); `session` carries the grade and the form, plus what the
 * sweep worked out for the session (which questions were asked, the story's marks, the switches that are per session).
 * `deps` are the things that reach outside, each replaceable in a test:
 *   phoneBattery(grade, form, lang)   the test file the phone ran (lib/batteries.js)
 *   clipOf(key, signal)               the recording as the model hears it: { base64 (mp3), durationSec }
 *   sliceOf(key, windows, signal)     stretches of one recording: [{ base64, durationSec }]
 *   pcmOf(clip, signal)               a clip as raw samples, for the voice check
 *   chatJSON(call)                    the model (scoring/llm.js); model() names it
 *   speechOf(clip, lang, signal)      optional speech-to-text → { words, text, model, cost, seconds }; none is bundled
 *   env, limits                       the environment to read; time limits in ms
 * and the switches as plain values: stopRules, letterGate, noEchoUr, childOnlyAnswer, ceiling, wordsPrompt,
 * storyMinute, lastWordFromRecording.
 *
 * The marks: the numbers a results page shows sit at the top ({ correct, attempted, per_minute, seconds_used } for a
 * timed task, { correct, of } for an untimed one); `detail` holds one entry per item and how the numbers came about;
 * `meta` what each outside call cost and how long it took. No prompt and no stored field carries a name.
 */

const { secondVoiceOn } = require('../env');
const { SECONDS, oneDecimal, band, mean, resultOf, keysOf } = require('./util');
const { shownVariant, phoneSpecFor } = require('./spec');
const { gateOn, voiceOf } = require('./gate');
const { scoreGrid, scoreOral, scorePassage, scoreQuestions } = require('./tasks');
const { VERSION, passageOf, isMcq, withFirstRow, MUL, notReached, compGate, gateMul, mcqMarks } = require('./rules');
const { plainRecord } = require('../letter-lists');

// a story that has several versions waits this long for its questions row (which says which version the phone
// showed), then goes by the phone's own rotation
const VARIANT_WAIT_MS = 10 * 60 * 1000;
const WAIT_FOR_CLIPS_MS = 2 * 60 * 1000;   // a questions task whose session ended this long ago is marked with what came

/**
 * The outside calls, made from this computer's files, ffmpeg and the model provider. `deps.fileOf(key)` says where a
 * recording's file is (the store knows); `deps.media` and `deps.llm` are made here when not given.
 */
function defaultDeps(deps = {}) {
  /* eslint-disable global-require */
  const env = deps.env;
  let media = deps.media || null;
  const mediaOf = () => { if (!media) media = require('../scoring/media')({ env }); return media; };
  let llm = deps.llm || null;
  const llmOf = () => { if (!llm) llm = require('../scoring/llm')({ env, fetch: deps.fetch }); return llm; };
  const fileOf = (key) => {
    const file = typeof deps.fileOf === 'function' ? deps.fileOf(key) : null;
    if (!file) { const e = new Error('recording_missing'); e.reason = 'recording_missing'; throw e; }
    return file;
  };
  return {
    env,
    chatJSON: (call) => llmOf().chatJSON(call),
    model: () => require('../scoring/models').modelFor(env),
    clipOf: async (key, signal) => {
      const m = mediaOf();
      const file = fileOf(key);
      const dur = (await m.probeDuration(file)) || (await m.decodedDuration(file)) || SECONDS + 5;
      const clip = await m.cutClip(file, 0, dur, 'mp3', signal);
      m.cleanup(clip.path);
      return { base64: clip.base64, durationSec: dur };
    },
    // the voice check: the clip the model hears, as 16 kHz mono samples
    pcmOf: (clip, signal) => require('../voice-activity').pcmOf(mediaOf(), clip, signal),
    // one recording for a whole part: read once, cut each item's stretch
    sliceOf: async (key, windows, signal) => {
      const m = mediaOf();
      const file = fileOf(key);
      const out = [];
      for (const w of windows) {
        const clip = await m.cutClip(file, w.from_s, w.to_s, 'mp3', signal);
        m.cleanup(clip.path);
        out.push({ base64: clip.base64, durationSec: Math.max(0.5, w.to_s - w.from_s) });
      }
      return out;
    },
    phoneBattery: () => null,
  };
  /* eslint-enable global-require */
}

/**
 * One task's row → marks. { ok: true, marks } | { ok: false, reason, retry }.
 */
async function scoreRow(row, session, deps = {}) {
  const d = { ...defaultDeps(deps), ...deps };
  const res = resultOf(row);
  // the questions answered by tapping are the phone's count, held to the spoken questions' reading floor
  if (isMcq(row.block) && res && res.mode === 'tap') return { ok: true, marks: { ...mcqMarks(row, session), meta: { seconds: 0, cost_usd: 0, calls: [] } } };
  // the story version the phone showed, when it left word of it (null: the switch is off or the story has one version)
  const shown = session.variantWait === true ? shownVariant(session, row, d.phoneBattery) : null;
  // the task is marked from the test file the phone ran: its items carry what was shown and the answer
  const found = phoneSpecFor(session, row, d.phoneBattery, shown);
  if (!found) return { ok: false, reason: 'task_not_in_bank', retry: true };
  const { spec: found0, variant } = found;
  // the phone showed plain waw / ye for the hamza letters; the card is marked with the letters shown
  const task = res && res.hamza_plain === true && found0.record ? { ...found0, record: plainRecord(found0.record) } : found0;
  const stops = d.stopRules === true;
  const rec = stops ? withFirstRow(task, task.record || {}) : (task.record || {});
  const passage = stops && Array.isArray(rec.questions) && session.passages ? session.passages.get(passageOf(row.block)) : null;
  const calls = [];
  const started = Date.now();
  // the second-voice check runs beside the marking, one per clip the marker read
  const voices = secondVoiceOn(d.env) ? [] : null;
  // each of these is on only for a real `true`
  const letterGate = d.letterGate === true;
  const noEchoUr = d.noEchoUr === true;
  const childOnlyAnswer = d.childOnlyAnswer === true;
  const wordsC = d.wordsPrompt === true;
  const storyMinute = d.storyMinute === true;
  if (voices) {
    const whole = d.clipOf;
    const check = (clip, key) => voiceOf(d, calls, clip, key);
    d.clipOf = async (key, signal) => { const clip = await whole(key, signal); voices.push(check(clip, key)); return clip; };
    // a section recording is cut per item for the marks; the voice check hears it whole, once
    const cut = d.sliceOf;
    if (cut) {
      d.sliceOf = async (key, windows, signal) => {
        const clips = await cut(key, windows, signal);
        voices.push(whole(key, signal).then((clip) => check(clip, key), () => ({ key, heard: null })));
        return clips;
      };
    }
  }
  try {
    let out;
    const gate = compGate(passage);   // null unless the stop rules are on
    if (gate) out = notReached(rec, res, gate);
    else if (task.kind === 'grid') out = await scoreGrid(task, rec, row, res, d, calls, Number(session.grade) || 3, { letterGate, wordsC });
    else if (task.kind === 'passage') out = await scorePassage(task, rec, row, res, d, calls, { letterGate, storyMinute });
    else if (task.kind === 'oral' && !Array.isArray(rec.questions)) out = await scoreOral(task, rec, row, res, d, calls, { childOnlyAnswer, letterGate });
    else if (Array.isArray(rec.questions)) out = await scoreQuestions(task, rec, row, res, d, calls, { noEchoUr, letterGate });
    else return { ok: false, reason: 'no_scorer_for_kind', retry: false };
    if (stops && row.block === MUL && session.sums && session.sums.known && !session.sums.right) out = gateMul(out);
    const confidence = mean(out.rows.map((r) => r.conf));
    const mutes = out.rows.filter((r) => r.no_speech).length;
    const heard = voices ? await Promise.all(voices) : null;
    if (heard) {
      const flagged = new Set(heard.filter((v) => v.heard === true).map((v) => v.key));
      const byItem = keysOf(row);
      out.rows.forEach((r) => {
        const k = byItem.find((x) => x.i === r.id);
        if (k ? flagged.has(k.key) : flagged.has(row.audio_r2_key)) r.second_voice = true;
      });
    }
    return {
      ok: true,
      marks: {
        version: VERSION,
        task: row.block,
        ...out.numbers,
        detail: {
          kind: task.kind,
          subtask: task.subtask || null,
          variant,
          ...(shown !== null ? { variant_from: shown ? shown.from : 'guess' } : {}),
          stopped_by_rule: !!out.stopped,
          ...(stops && out.stopDetail ? { stop_detail: out.stopDetail } : {}),
          ...(stops && out.why ? { stop_why: out.why } : {}),
          ...(stops && out.gated ? { gated: true, raw: out.raw } : {}),
          ...(stops && Array.isArray(rec.questions) ? { of_all: rec.questions.length, of_asked: out.asked ?? out.rows.length } : {}),
          ...(out.tapped != null ? { last_word_tapped: out.tapped } : {}),
          ...(out.lastWord ? { last_word_source: out.lastWord.source, last_word_heard: out.lastWord.heard, ...(out.lastWord.check ? { last_word_check: out.lastWord.check } : {}) } : {}),
          ...(out.section ? { section: true } : {}),
          ...(out.letterGate ? { letter_gate: 'voice_activity' } : {}),
          ...(out.ceiling || {}),
          ...(out.repeat ? { repeat: out.repeat } : {}),
          ...(rec.list_version != null ? { list_version: rec.list_version } : {}),
          confidence,
          ...(heard ? { second_voice: heard.some((v) => v.heard === true), second_voice_clips: heard.filter((v) => v.heard === true).length, second_voice_checked: heard.filter((v) => v.heard !== null).length } : {}),
          ...(gateOn(d) ? { confidence_band: mutes ? 'low' : band(confidence), no_speech: mutes > 0 && mutes === out.rows.length, no_speech_items: mutes } : {}),
          items: out.rows,
        },
        model_versions: { counts: d.model() },
        meta: { seconds: oneDecimal((Date.now() - started) / 1000), cost_usd: Math.round(calls.reduce((a, c) => a + (Number(c.cost) || 0), 0) * 1e5) / 1e5, calls },
      },
    };
  } catch (e) {
    return { ok: false, reason: (e && e.reason) || 'internal_error', retry: true, detail: String((e && e.message) || '').slice(0, 200), calls };
  }
}

/**
 * A row is ready once nothing it depends on is still to come: a questions task has every asked clip (or its session
 * ended a while ago), questions have their story's marks, times tables have the sums' marks before them.
 * `load` is the test-file loader (needed to know whether a story has versions); `clipWaitMs` the optional clip wait.
 */
function ready(row, session, nowMs, { load = null, clipWaitMs = null } = {}) {
  const res = resultOf(row);
  if (!res) return false;
  // the stop rules: questions wait for their story's marks (a story stopped on line 1 means they were not reached)
  // a row never waits on itself: only a `_comp` (or `_mcq`) row names another task (its story)
  const own = passageOf(row.block) === row.block;
  // the tapped questions wait for their story's marks too (the reading floor is applied on them)
  const waits = session.stopRules === true || (session.mcqFloor === true && isMcq(row.block));
  const passage = !own && waits && session.passages ? session.passages.get(passageOf(row.block)) : null;
  if (passage && passage.pending) {
    // a story whose recording never came (not parked) is awaited only until a while after the LATER of the session's
    // end and this row's own arrival (a test synced hours later still waits from its sync)
    const ended = Date.parse(session.finished_at || session.client_finished_at || '') || 0;
    const anchor = ended > 0 ? Math.max(ended, Date.parse(row.updated_at || '') || 0) : 0;
    if (!(passage.unparked && anchor > 0 && nowMs - anchor > WAIT_FOR_CLIPS_MS)) return false;
  }
  // a story with several versions waits for its questions row (which says which version the phone showed), not past
  // the session's end or VARIANT_WAIT_MS
  if (session.variantWait === true && own && load && shownVariant(session, row, load) === undefined) {
    const ended = Date.parse(session.finished_at || session.client_finished_at || '') || 0;
    const touched = Date.parse(row.updated_at || '') || 0;
    if (!ended && !(touched > 0 && nowMs - touched > VARIANT_WAIT_MS)) return false;
  }
  // the stop rules: times tables wait for the adding / taking-away marks (none right means they are not counted)
  if (session.stopRules === true && row.block === MUL && session.sums && session.sums.pending) return false;
  if (!['oral'].includes(row.response_mode) || row.audio_r2_key) return true;
  const asked = Array.isArray(res.asked) ? res.asked : [];
  const keys = keysOf(row);
  if (asked.length && asked.every((id) => keys.some((k) => k.i === id))) return true;
  const quiet = clipWaitMs;
  const touched = Date.parse(row.updated_at || '') || 0;
  if (quiet != null && touched > 0) return nowMs - touched > quiet;
  const ended = Date.parse(session.finished_at || session.client_finished_at || '') || Date.parse(row.updated_at || '') || 0;
  return ended > 0 && nowMs - ended > WAIT_FOR_CLIPS_MS;
}

module.exports = { VARIANT_WAIT_MS, WAIT_FOR_CLIPS_MS, defaultDeps, scoreRow, ready };
