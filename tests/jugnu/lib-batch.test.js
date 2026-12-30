'use strict';

/**
 * The page sends what happened in batches and sends a batch again until it is acknowledged, so the same batch twice
 * must change nothing: no event twice, no result overwritten once it has marks. Events are cleaned on the way in: only
 * the kinds the session keeps, each with a bounded value. Tap and keypad tasks arrive already marked by the phone.
 */

const fs = require('fs');
const path = require('path');
const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

const eventsFile = (dataDir, id) => path.join(dataDir, 'sessions', id, 'events.jsonl');
const eventLines = (dataDir, id) => fs.readFileSync(eventsFile(dataDir, id), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const sessionOnDisk = (dataDir, id) => kit.readJson(path.join(dataDir, 'sessions', id, 'session.json'));

describe('sink.batch: what is accepted', () => {
  test('a first batch is acknowledged to its last event', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const body = kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'task_start', { task_id: 'ma.discrimination2' }), kit.ev(2, 'task_end', { task_id: 'ma.discrimination2' })] });
    expect(jugnu.sink.batch(s.id, body)).toEqual({ ackedTo: 2 });
  });

  test('an unknown session is not found', () => {
    const { jugnu } = kit.make();
    expect(jugnu.sink.batch('no-such-session', kit.batch())).toEqual({ status: 404, error: 'not_found' });
  });

  test.each([
    ['events is not a list', { seqFrom: 0, seqTo: 0, events: 'x', results: [] }],
    ['results is not a list', { seqFrom: 0, seqTo: 0, events: [], results: null }],
    ['seqTo is negative', { seqFrom: 0, seqTo: -1, events: [], results: [] }],
    ['seqTo is not a whole number', { seqFrom: 0, seqTo: 1.5, events: [], results: [] }],
    ['an event has no seq', { seqFrom: 0, seqTo: 0, events: [{ type: 'task_start' }], results: [] }],
    ['an event has no type', { seqFrom: 0, seqTo: 0, events: [{ seq: 0 }], results: [] }],
    ['a result names no task', { seqFrom: 0, seqTo: 0, events: [], results: [{ mode: 'tap' }] }],
    ['a result names a task that is not a task id', { seqFrom: 0, seqTo: 0, events: [], results: [{ task_id: '../x' }] }],
    ['too many events', { seqFrom: 0, seqTo: 600, events: Array.from({ length: 501 }, (_, k) => ({ seq: k, type: 'voice' })), results: [] }],
    ['no body at all', undefined],
  ])('a bad batch (%s) is refused as bad_batch, never thrown', (_, body) => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    expect(jugnu.sink.batch(s.id, body)).toEqual({ status: 400, error: 'invalid', reason: 'bad_batch' });
    expect(fs.existsSync(eventsFile(dataDir, s.id))).toBe(false);
  });
});

describe('sink.batch: the same batch twice changes nothing', () => {
  test('events are kept once, in the append-only file and on the session', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const body = kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'handover_in'), kit.ev(2, 'end_section', { task_id: 'en.words4', value: { by: 'coach' } })] });
    expect(jugnu.sink.batch(s.id, body)).toEqual({ ackedTo: 2 });
    expect(jugnu.sink.batch(s.id, body)).toEqual({ ackedTo: 2 });
    expect(jugnu.sink.batch(s.id, JSON.parse(JSON.stringify(body)))).toEqual({ ackedTo: 2 });
    expect(eventLines(dataDir, s.id).map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(sessionOnDisk(dataDir, s.id).device.events.map((e) => [e.seq, e.type])).toEqual([[0, 'session_start'], [1, 'handover_in'], [2, 'end_section']]);
  });

  test('a later batch adds only its own events; an overlapping resend adds none twice', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'handover_in')] }));
    jugnu.sink.batch(s.id, kit.batch({ from: 1, events: [kit.ev(1, 'handover_in'), kit.ev(2, 'handover_out'), kit.ev(3, 'mercy', { task_id: 'en.story_w3' })] }));
    expect(eventLines(dataDir, s.id).map((e) => e.seq)).toEqual([0, 1, 2, 3]);
    expect(sessionOnDisk(dataDir, s.id).device.last_seq).toBe(3);
  });

  test('the last sequence number only grows (an old batch arriving late does not move it back)', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ from: 5, events: [kit.ev(5, 'voice'), kit.ev(6, 'voice')] }));
    jugnu.sink.batch(s.id, kit.batch({ from: 0, events: [kit.ev(0, 'session_start'), kit.ev(1, 'voice')] }));
    expect(sessionOnDisk(dataDir, s.id).device.last_seq).toBe(6);
    expect(jugnu.sink.status(s.id).lastSeq).toBe(6);
  });

  test('a result that has its marks is never written again', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    const first = kit.readRow(dataDir, s.id, 'ma.discrimination2');
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2', { correct: 0, incorrect: 3 })] }));
    const again = kit.readRow(dataDir, s.id, 'ma.discrimination2');
    expect(again.ai_marks).toEqual(first.ai_marks);
    expect(again.responses).toEqual(first.responses);
    expect(again.ai_scored_at).toBe(first.ai_scored_at);
  });
});

describe('sink.batch: the phone marks tap and keypad tasks itself', () => {
  test('a tap result is stored with the phone\'s marks, corrected for guessing', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    const row = kit.readRow(dataDir, s.id, 'ma.discrimination2');
    expect(row).toMatchObject({ session_id: s.id, block: 'ma.discrimination2', response_mode: 'tap', ai_status: 'scored', ai_model_versions: { scorer: 'tap-v1' }, audio_r2_key: null });
    // 2 right, 1 wrong, 2 options: 2 - 1 / (2 - 1) = 1
    expect(row.ai_marks).toEqual({ tap_correct: 2, tap_attempted: 3, options_n: 2, chance_corrected: 1, items_per_min: 9.5, stop_reason: 'done' });
    expect(row.responses[0]).toMatchObject({ kind: 'result', task_id: 'ma.discrimination2', mode: 'tap' });
    expect(row.responses.filter((r) => r.kind === 'answer')).toHaveLength(3);
  });

  test('a keypad result is stored with the keypad numbers', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [{ task_id: 'ma.add2i', mode: 'keypad', scored_on: 'phone', correct: 3, attempted: 3, per_minute: 12, stop_reason: 'done', answers: [] }] }));
    expect(kit.readRow(dataDir, s.id, 'ma.add2i').ai_marks).toEqual({ keypad_correct: 3, keypad_attempted: 3, items_per_min: 12, stop_reason: 'done' });
  });

  test('a read-aloud result has no marks yet: it waits for its recording', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4', { cells: [{ i: 0 }, { i: 1 }] })] }));
    expect(kit.readRow(dataDir, s.id, 'en.words4')).toMatchObject({ response_mode: 'record', ai_marks: null, ai_status: 'pending' });
    expect(jugnu.sink.status(s.id)).toMatchObject({ tasksDone: ['en.words4'], audio: [], audioWaiting: ['en.words4'] });
  });
});

describe('sink.batch: events are cleaned on the way in', () => {
  test('only the kinds the session keeps stay on it; every clean event is in the append-only file', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'task_start', { task_id: 'en.words4' }), kit.ev(2, 'something_new'), kit.ev(3, 'mercy', { task_id: 'en.words4' })] }));
    expect(sessionOnDisk(dataDir, s.id).device.events.map((e) => e.type)).toEqual(['session_start', 'mercy']);
    expect(eventLines(dataDir, s.id).map((e) => e.type)).toEqual(['session_start', 'task_start', 'something_new', 'mercy']);
  });

  test('a kept event has exactly seq, type, task_id, at and data; a value over 300 characters is dropped, not cut', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [
      kit.ev(0, 'lang_switch', { task_id: 'en.words4', value: { from: 'en', to: 'ur' }, extra: 'never kept', name: 'never kept' }),
      kit.ev(1, 'voice', { value: 'x'.repeat(400) }),
      kit.ev(2, 'voice', { data: { ok: true } }),
      { seq: 3, type: 'voice', at: 12345, task_id: 99 },
    ] }));
    expect(sessionOnDisk(dataDir, s.id).device.events).toEqual([
      { seq: 0, type: 'lang_switch', task_id: 'en.words4', at: kit.ev(0, 'x').at, data: { from: 'en', to: 'ur' } },
      { seq: 1, type: 'voice', task_id: null, at: kit.ev(1, 'x').at, data: null },
      { seq: 2, type: 'voice', task_id: null, at: kit.ev(2, 'x').at, data: { ok: true } },
      { seq: 3, type: 'voice', task_id: null, at: null, data: null },
    ]);
  });

  test('a practice tap keeps its item; at most four practice taps of one part are kept', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const taps = Array.from({ length: 6 }, (_, k) => kit.ev(k, 'practice_answer', { task_id: 'ma.missing4', item_id: `p${k}`, value: { value: k, ok: k % 2 === 0, try: 1 } }));
    jugnu.sink.batch(s.id, kit.batch({ events: [...taps, kit.ev(6, 'practice_answer', { task_id: 'ma.add2i', item_id: 'bad id!' })] }));
    const kept = sessionOnDisk(dataDir, s.id).device.events;
    expect(kept.filter((e) => e.task_id === 'ma.missing4').map((e) => e.item_id)).toEqual(['p0', 'p1', 'p2', 'p3']);
    expect(kept.find((e) => e.task_id === 'ma.add2i')).not.toHaveProperty('item_id');
  });

  test('the first session start and the last sound check are the ones kept', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [
      kit.ev(0, 'session_start'), kit.ev(1, 'audio_check', { value: { heard: false, tries: 1 } }),
      kit.ev(2, 'audio_check', { value: { heard: true, tries: 2 } }), kit.ev(3, 'session_start'),
    ] }));
    jugnu.sink.batch(s.id, kit.batch({ from: 4, events: [kit.ev(4, 'session_start'), kit.ev(5, 'audio_check', { value: { heard: true, tries: 3 } })] }));
    const kept = sessionOnDisk(dataDir, s.id).device.events;
    expect(kept.filter((e) => e.type === 'session_start').map((e) => e.seq)).toEqual([0]);
    expect(kept.filter((e) => e.type === 'audio_check').map((e) => [e.seq, e.data.tries])).toEqual([[5, 3]]);
  });

  test('the session keeps at most 200 ordinary events, but never drops a skip or a stop', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const many = Array.from({ length: 260 }, (_, k) => kit.ev(k, k === 255 ? 'end_test' : 'voice'));
    jugnu.sink.batch(s.id, kit.batch({ events: many }));
    const kept = sessionOnDisk(dataDir, s.id).device.events;
    expect(kept.filter((e) => e.type === 'voice')).toHaveLength(200);
    expect(kept.filter((e) => e.type === 'end_test').map((e) => e.seq)).toEqual([255]);
    expect(eventLines(dataDir, s.id)).toHaveLength(260);
  });
});

describe('sink.batch: the session\'s own record', () => {
  test('start, end and the timings come from the phone\'s clock; the end of the test completes the session', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'task_start', { task_id: 'en.words4' }), kit.ev(2, 'task_end', { task_id: 'en.words4' })] }));
    expect(jugnu.sessions.get(s.id).status).toBe('in_progress');
    jugnu.sink.batch(s.id, kit.batch({ from: 3, events: [kit.ev(3, 'battery_end')] }));
    const on = sessionOnDisk(dataDir, s.id);
    expect(on.status).toBe('completed');
    expect(on.client_started_at).toBe(kit.ev(0, 'x').at);
    expect(on.client_finished_at).toBe(kit.ev(3, 'x').at);
    expect(typeof on.finished_at).toBe('string');
    expect(on.timings).toMatchObject({ 'sa.session_start': kit.ev(0, 'x').at, 'sa.en.words4.task_start': kit.ev(1, 'x').at, 'sa.en.words4.task_end': kit.ev(2, 'x').at, 'sa.battery_end': kit.ev(3, 'x').at });
    expect(typeof on.timings['sa.finished']).toBe('string');
  });

  test('the device fields are the last batch\'s, except the screen: the narrowest width and the tallest height seen', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'voice')], device: { ...kit.DEVICE, vw: 360, vh: 700, ua: 'first' } }));
    jugnu.sink.batch(s.id, kit.batch({ from: 1, events: [kit.ev(1, 'voice')], device: { ...kit.DEVICE, vw: 412, vh: 640, ua: 'second', secret_field: 'not kept' } }));
    jugnu.sink.batch(s.id, kit.batch({ from: 2, events: [kit.ev(2, 'voice')], device: { ...kit.DEVICE, vw: 320, vh: 800, ua: 'third' } }));
    const dev = sessionOnDisk(dataDir, s.id).device;
    expect(dev).toMatchObject({ vw: 320, vh: 800, ua: 'third', mic_ok: true, block: 'full' });
    expect(dev).not.toHaveProperty('secret_field');
  });
});
