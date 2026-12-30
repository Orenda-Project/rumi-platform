'use strict';

/**
 * Two optional checks on a clip, both off unless switched on in the environment (lib/env.js):
 *
 *   the speech gate (JUGNU_SPEECH_GATE=on)    is there an answer in this clip at all? A clip with none is "no
 *     response": each of its items is not reached / no answer, confidence 0, no_speech: true, never correct. Without
 *     it, a model handed a near-silent clip can give back the expected answer as if it had heard it.
 *   the second-voice flag (JUGNU_SECOND_VOICE=on)   is another person heard speaking? A flag on the results, never a
 *     change of mark.
 *
 * The gate decides in this order. A clip shorter than the shortest possible answer (JUGNU_MIN_SPEECH_S) holds none and
 * is sent nowhere. A letters clip, with the `letterGate` switch on, is measured for voice on the audio itself
 * (lib/voice-activity.js): a child saying a bare letter sound says no word a speech-to-text engine would report. Any
 * other clip goes to speech-to-text when the library was given one (`speechOf`; none is bundled): no word heard is no
 * answer. And when the model itself reports that no child is heard (found: false), its marks do not stand.
 */

const { voiceActivity } = require('../voice-activity');
const { speechGateOn, minSpeechS } = require('../env');
const { bounded, limitOf } = require('./calls');
const { oneDecimal } = require('./util');
const { VOICE_PROMPT, VOICE_SCHEMA, VOICE_MAX_TOKENS } = require('./prompts');

const gateOn = (deps) => speechGateOn(deps.env);

/**
 * The speech gate, as a reason: 'duration' when the clip is shorter than the shortest answer, 'no_words' when
 * speech-to-text hears no word in it, false when it hears some, null when it cannot say (gate off, no speech-to-text,
 * or it failed): then the model's verdicts stand as they are. Every caller mutes on any truthy reason. `heard` (when
 * given) gets what speech-to-text heard, for the echo check. `vad` (letter tasks with the `letterGate` switch): no
 * speech-to-text call; the voice-activity check decides instead: 'no_voice' when it fails, false when it passes; the
 * call record says model 'voice_activity' with the check's numbers, and `heard.vad` gets them. A check that cannot run
 * leaves the decision to speech-to-text as before (never to the model alone).
 */
async function silent(deps, calls, clip, lang, heard = null, { vad = false } = {}) {
  if (!gateOn(deps)) return null;
  const dur = Number(clip && clip.durationSec);
  if (Number.isFinite(dur) && dur < minSpeechS(deps.env)) {
    calls.push({ job: 'child_test.sa_speech_gate', model: 'duration', cost: 0, seconds: 0, error: null, words: 0, clip_s: oneDecimal(dur) });
    return 'duration';
  }
  if (vad) {
    const clipS = Number.isFinite(dur) ? { clip_s: oneDecimal(dur) } : {};
    const t0 = Date.now();
    try {
      const pcm = await bounded('vad', limitOf(deps, 'vad'), (signal) => deps.pcmOf(clip, signal));
      const a = voiceActivity(pcm.samples, pcm.rate);
      calls.push({ job: 'child_test.sa_speech_gate', model: 'voice_activity', cost: 0, seconds: oneDecimal((Date.now() - t0) / 1000), error: null, ...clipS, vad_voiced_ms: a.voiced_ms, vad_share: a.share, vad_floor_db: a.floor_db, vad_margin_db: a.margin_db, vad_pass: a.pass });
      if (heard) heard.vad = a;
      return a.pass ? false : 'no_voice';
    } catch (e) {
      calls.push({ job: 'child_test.sa_speech_gate', model: 'voice_activity', cost: 0, seconds: oneDecimal((Date.now() - t0) / 1000), error: `vad_failed: ${String((e && e.message) || e).slice(0, 100)}`, ...clipS });
      if (e && e.reason === 'timeout') throw e;
    }
  }
  if (!deps.speechOf) return null;
  try {
    const s = await bounded('stt', limitOf(deps, 'stt'), (signal) => deps.speechOf(clip, lang, signal));
    calls.push({ job: 'child_test.sa_speech_gate', model: s.model || 'stt', cost: s.cost == null ? null : Math.round(s.cost * 1e5) / 1e5, seconds: oneDecimal(s.seconds || 0), error: null, words: s.words });
    if (heard && typeof s.text === 'string') heard.text = s.text;
    if (heard && Number.isInteger(s.words)) heard.words = s.words;
    return Number.isInteger(s.words) ? (s.words === 0 ? 'no_words' : false) : null;
  } catch (e) {
    calls.push({ job: 'child_test.sa_speech_gate', model: 'stt', cost: null, seconds: 0, error: String((e && e.message) || e).slice(0, 120) });
    if (e && e.reason === 'timeout') throw e; // no answer is not "speech-to-text cannot say": the row is retried
    return null;
  }
}

// the echo check: letters only (no vowel marks, punctuation or spaces), compared as character pairs
const bare = (t) => String(t || '').toLowerCase().normalize('NFC').replace(/[\u064B-\u065F\u0670\u06EA-\u06ED]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
const pairs = (t) => { const b = bare(t); const out = []; for (let i = 0; i + 1 < b.length; i += 1) out.push(b.slice(i, i + 2)); return b.length === 1 ? [b] : out; };
const arabic = (t) => (String(t).match(/[\u0600-\u06FF]/g) || []).length > (String(t).match(/[a-z]/gi) || []).length;
/** Share of a's character pairs that are also in b (0–1). */
function within(a, b) {
  const A = pairs(a); const B = new Set(pairs(b));
  return A.length ? A.filter((x) => B.has(x)).length / A.length : 0;
}
/**
 * A "correct" to distrust: the model's heard text is the expected answer (an accepted answer, near word for word) and
 * speech-to-text, in the same script, heard little of it. A model echoes the answer it was given when the clip holds
 * none. Needs what speech-to-text heard, so it only ever acts when the gate ran with one.
 */
function echoed(q, g, sttText) {
  if (!g || g.verdict !== 'correct' || typeof sttText !== 'string') return false;
  const said = String(g.answer || '');
  if (!bare(said) || (bare(sttText) && arabic(said) !== arabic(sttText))) return false;
  const isAccept = (q.accept || []).some((a) => within(said, a) >= 0.8 && within(a, said) >= 0.8);
  return isAccept && within(said, sttText) < 0.5;
}

/** A clip with no speech: each of its items is not reached (timed) / no answer (questions), conf 0, never correct. */
const MUTE = { verdict: 'not_reached', heard: '', conf: 0, no_speech: true };

/**
 * What a gate override leaves on the item, so the decision can be re-made from the stored marks: the clip's length and
 * how many words speech-to-text heard in it, when it ran. The transcript itself (stt_text, cut to 80 code points) is
 * kept ONLY where `text` is asked for: the echo override, where it is the phone's own question by construction. A
 * muted clip never stores it (it could hold an adult's words or a child's name). The model's own answer is added by
 * the caller (raw_verdict, raw_heard).
 */
const sttNote = (heard, clip, { text = false } = {}) => ({
  ...(clip && Number.isFinite(Number(clip.durationSec)) ? { clip_s: oneDecimal(Number(clip.durationSec)) } : {}),
  ...(heard && Number.isInteger(heard.words) ? { stt_words: heard.words, ...(text ? { stt_text: Array.from(String(heard.text || '')).slice(0, 80).join('') } : {}) } : {}),
});

/**
 * The second-voice flag: is another person heard in this clip? { key, heard: true | false | null (not checked) }.
 * One small model call beside the marking; the marking prompts are not touched. A check that fails is "not checked",
 * never a failed row.
 */
async function voiceOf(deps, calls, clip, key) {
  const dur = Number(clip && clip.durationSec);
  if (Number.isFinite(dur) && dur < minSpeechS(deps.env)) return { key, heard: false };
  const model = deps.model();
  let r;
  try {
    r = await bounded('model', limitOf(deps, 'model'), (signal) => deps.chatJSON({ model, prompt: VOICE_PROMPT, schema: VOICE_SCHEMA, audio: { data: clip.base64, format: 'mp3', key }, job: 'child_test.sa_second_voice', maxTokens: VOICE_MAX_TOKENS, signal }));
  } catch (e) {
    calls.push({ job: 'child_test.sa_second_voice', model, cost: null, seconds: 0, error: (e && e.reason) || 'model_failed' });
    return { key, heard: null };
  }
  const said = r.json && typeof r.json.second_voice === 'boolean' ? r.json.second_voice : null;
  const rec = { job: 'child_test.sa_second_voice', model, cost: r.cost == null ? null : Math.round(r.cost * 1e5) / 1e5, seconds: oneDecimal(r.seconds || 0), error: r.error || null, second_voice: said, who: (r.json && r.json.who) || null, ...(r.detail ? { detail: r.detail } : {}) };
  calls.push(rec);
  return { key, heard: said };
}

module.exports = { gateOn, silent, bare, within, echoed, MUTE, sttNote, voiceOf };
