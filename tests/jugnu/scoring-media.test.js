'use strict';

/**
 * The recording is turned into what the model hears with ffmpeg: a 16 kHz mono mp3. ffmpeg is found from FFMPEG_PATH,
 * else on the PATH, else from an ffmpeg package if one happens to be installed; when there is none the library says so
 * and marks nothing. The tests that run ffmpeg skip themselves where it is not installed.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const createMedia = require('../../jugnu/lib/scoring/media');
const { voiceActivity } = require('../../jugnu/lib/voice-activity');
const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

const onPath = (() => { try { return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0; } catch (_) { return false; } })();
const withFfmpeg = onPath ? test : test.skip;

/** A WAV file: `seconds` of a tone that is on for a quarter of a second and off for a quarter. */
function tone(seconds = 3, rate = 16000) {
  const n = seconds * rate;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) data.writeInt16LE(Math.floor(i / (rate / 4)) % 2 === 0 ? Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / rate)) : 0, i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

describe('finding ffmpeg', () => {
  test('FFMPEG_PATH that is not there: no ffmpeg, and no fall back to another one', () => {
    const media = createMedia({ env: { FFMPEG_PATH: '/no/such/folder/ffmpeg' } });
    expect(media.ffmpegPath()).toBeNull();
    expect(media.available()).toBe(false);
  });

  (process.platform === 'win32' ? test.skip : test)('a working FFMPEG_PATH is used as it is', () => {
    // a stand-in program that answers "-version" with exit 0, which is all the check asks of a path
    const file = path.join(kit.tmpDir('jugnu-ffmpeg-'), 'ffmpeg');
    fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const media = createMedia({ env: { FFMPEG_PATH: file } });
    expect(media.ffmpegPath()).toBe(file);
    expect(media.available()).toBe(true);
  });

  test('nothing is run when the module is loaded or made', () => {
    const media = createMedia({ env: { FFMPEG_PATH: '/no/such/folder/ffmpeg' } });
    expect(typeof media.cutClip).toBe('function');
  });

  withFfmpeg('with no FFMPEG_PATH, ffmpeg on the PATH is found', () => {
    const media = createMedia({ env: { PATH: process.env.PATH } });
    expect(media.ffmpegPath()).toBe('ffmpeg');
    expect(media.available()).toBe(true);
  });
});

describe('cutting what the model hears', () => {
  withFfmpeg('a recording becomes a 16 kHz mono mp3 with its length', async () => {
    const dir = kit.tmpDir('jugnu-media-');
    const file = path.join(dir, 'rec.webm'); // the name says webm; ffmpeg reads what is inside
    fs.writeFileSync(file, tone(3));
    const media = createMedia({ env: { PATH: process.env.PATH } });
    const dur = (await media.probeDuration(file)) || (await media.decodedDuration(file));
    expect(dur).toBeGreaterThan(2.9);
    expect(dur).toBeLessThan(3.1);
    const clip = await media.cutClip(file, 0, dur, 'mp3');
    expect(Buffer.from(clip.base64, 'base64').length).toBeGreaterThan(1000);
    // the cut is a temporary file the caller removes
    expect(fs.existsSync(clip.path)).toBe(true);
    media.cleanup(clip.path);
    expect(fs.existsSync(clip.path)).toBe(false);
    const back = path.join(dir, 'clip.mp3');
    fs.writeFileSync(back, Buffer.from(clip.base64, 'base64'));
    const info = spawnSync('ffmpeg', ['-hide_banner', '-i', back], { encoding: 'utf8' }).stderr;
    expect(info).toMatch(/Audio: mp3/);
    expect(info).toMatch(/16000 Hz, mono/);
  });

  withFfmpeg('end to end with real ffmpeg: upload, cut, voice check, marks (the model is a stand-in)', async () => {
    const said = kit.model(() => kit.positions(['c', 'c', 'w']));
    const { jugnu, dataDir } = kit.make({ env: { PATH: process.env.PATH, JUGNU_SPEECH_GATE: 'on' }, scoring: { chatJSON: said.chatJSON } });
    expect(jugnu.scoring.status()).toEqual({ ready: true, missing: [], model: 'google/gemini-3.8-flash' });
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.letter_names5', { base_n: 5, cells: [{ i: 0 }, { i: 1 }, { i: 2 }], time_used_ms: 3000 })] }));
    await kit.sendRecording(jugnu, s.id, 'en.letter_names5', { body: tone(3) });
    await jugnu.scoring.idle();
    const row = kit.readRow(dataDir, s.id, 'en.letter_names5');
    expect(row.ai_status).toBe('scored');
    expect(row.ai_marks).toMatchObject({ correct: 2, attempted: 3, seconds_used: 3 });
    // the model got an mp3 cut by ffmpeg, and the letter gate measured voice in it
    expect(Buffer.from(said.calls[0].audio.data, 'base64').length).toBeGreaterThan(1000);
    expect(row.ai_marks.meta.calls[0]).toMatchObject({ job: 'child_test.sa_speech_gate', model: 'voice_activity', vad_pass: true });
    // no temporary file is left in the session's folder
    expect(fs.readdirSync(path.join(dataDir, 'sessions', s.id, 'audio'))).toEqual(['en.letter_names5.webm']);
  });
});

describe('the voice check on a clip (no ffmpeg needed: it works on samples)', () => {
  test('silence is no voice; bursts of sound with pauses are voice; a steady hum is not', () => {
    const rate = 16000;
    const silence = new Int16Array(rate * 2);
    expect(voiceActivity(silence, rate)).toMatchObject({ voiced_ms: 0, pass: false });
    const speech = new Int16Array(rate * 2);
    for (let i = 0; i < speech.length; i += 1) speech[i] = Math.floor(i / 4000) % 2 === 0 ? Math.round(12000 * Math.sin(i / 5)) : Math.round(20 * Math.sin(i / 3));
    expect(voiceActivity(speech, rate)).toMatchObject({ voiced_ms: 1000, share: 0.5, pass: true });
    const hum = new Int16Array(rate * 2);
    for (let i = 0; i < hum.length; i += 1) hum[i] = Math.round(3000 * Math.sin(i / 5));
    expect(voiceActivity(hum, rate).pass).toBe(false);
    expect(voiceActivity(new Int16Array(0), rate)).toEqual({ voiced_ms: 0, share: 0, floor_db: null, margin_db: null, pass: false, total_ms: 0 });
  });
});
