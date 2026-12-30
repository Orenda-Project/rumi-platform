'use strict';

/**
 * A recording reaches the server in three steps, as with a signed upload link: the page asks for a place to put it
 * (presign), puts the bytes there (upload), then says it is there (register). The upload is allowed by its key alone,
 * so the key is unguessable, works once per presign, and can only ever name a file inside its own session's folder.
 */

const fs = require('fs');
const path = require('path');
const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

const ORIGIN = 'http://localhost:4747';
const presign = (jugnu, id, body) => jugnu.sink.presign(id, body, { origin: ORIGIN });
const filesUnder = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String) : []);

describe('sink.presign', () => {
  test('answers a key, an upload address on this server, the type, the time it lasts and the size limit', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm;codecs=opus', bytes: 4096 });
    expect(pre).toEqual({ key: expect.any(String), url: `${ORIGIN}/jugnu/upload/${encodeURIComponent(pre.key)}`, contentType: 'audio/webm', expiresIn: 900, maxBytes: 25 * 1024 * 1024 });
    expect(pre.key).toMatch(/\.webm$/);
    expect(pre.key).toContain(s.id);
  });

  test('with no origin the address is a path on the same server', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const pre = jugnu.sink.presign(s.id, { taskId: 'en.words4', mime: 'audio/mp4', bytes: 10 }, { origin: '' });
    expect(pre.url).toBe(`/jugnu/upload/${encodeURIComponent(pre.key)}`);
    expect(pre.key).toMatch(/\.m4a$/);
  });

  test('the key cannot be guessed: it carries 32 random hex characters that differ from session to session', () => {
    const { jugnu } = kit.make();
    const a = kit.session(jugnu);
    const b = kit.session(jugnu);
    const ka = presign(jugnu, a.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 1 }).key;
    const kb = presign(jugnu, b.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 1 }).key;
    const secret = (k) => /\/([a-f0-9]{32})\//.exec(k)[1];
    expect(secret(ka)).not.toBe(secret(kb));
    // the same task of the same session gets the same key again, so a retry lands on the same file
    expect(presign(jugnu, a.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 1 }).key).toBe(ka);
  });

  test('one spoken answer of a task gets its own key', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const whole = presign(jugnu, s.id, { taskId: 'en.story_comp_w3', mime: 'audio/webm', bytes: 1 }).key;
    const one = presign(jugnu, s.id, { taskId: 'en.story_comp_w3', itemId: 'en.story_w3.q1', mime: 'audio/webm', bytes: 1 }).key;
    expect(one).not.toBe(whole);
    expect(one).toContain('en.story_comp_w3__en.story_w3.q1');
  });

  test.each([
    ['a task id that is not one', { taskId: 'words', mime: 'audio/webm' }, 'bad_task'],
    ['a task id with a path in it', { taskId: 'en.../../x', mime: 'audio/webm' }, 'bad_task'],
    ['an item id with a slash', { taskId: 'en.words4', itemId: 'a/b', mime: 'audio/webm' }, 'bad_item'],
    ['a type that is not audio', { taskId: 'en.words4', mime: 'text/html' }, 'wrong_type'],
    ['no type', { taskId: 'en.words4' }, 'wrong_type'],
    ['a recording over the limit', { taskId: 'en.words4', mime: 'audio/webm', bytes: 26 * 1024 * 1024 }, 'too_large'],
  ])('refuses %s', (_, body, reason) => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    expect(presign(jugnu, s.id, body)).toEqual({ status: 400, error: 'invalid', reason });
  });

  test('an unknown session is not found; a missing body is refused, never thrown', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    expect(presign(jugnu, 'no-such-session', { taskId: 'en.words4', mime: 'audio/webm' })).toEqual({ status: 404, error: 'not_found' });
    expect(presign(jugnu, s.id, undefined)).toEqual({ status: 400, error: 'invalid', reason: 'bad_task' });
  });

  test('a deployment that keeps no recordings answers skip, and the page keeps none', () => {
    const { jugnu } = kit.make({ env: { JUGNU_KEEP_AUDIO: 'off' } });
    const s = kit.session(jugnu);
    expect(presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 1 })).toEqual({ skip: true, reason: 'audio_off' });
  });
});

describe('sink.upload', () => {
  test('writes the recording inside the session\'s folder and answers its size', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 2048 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(2048)), { contentType: 'audio/webm;codecs=opus', contentLength: 2048 })).toEqual({ bytes: 2048 });
    const file = path.join(dataDir, 'sessions', s.id, 'audio', 'en.words4.webm');
    expect(fs.statSync(file).size).toBe(2048);
    // no temporary file is left beside it
    expect(fs.readdirSync(path.dirname(file))).toEqual(['en.words4.webm']);
  });

  test('a key is good for one upload; asking again (presign) makes it good for one more', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), {})).toEqual({ bytes: 10 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(99)), {})).toEqual({ status: 404, error: 'not_found' });
    presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 20 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(20)), {})).toEqual({ bytes: 20 });
    expect(fs.statSync(path.join(dataDir, 'sessions', s.id, 'audio', 'en.words4.webm')).size).toBe(20);
  });

  test('a key that was never given out is refused: right shape, wrong secret', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    const forged = pre.key.replace(/\/[a-f0-9]{32}\//, `/${'0'.repeat(32)}/`);
    expect(await jugnu.sink.upload(forged, kit.stream(kit.bytes(10)), {})).toEqual({ status: 404, error: 'not_found' });
    // the right secret, but a task nobody asked a place for
    const other = pre.key.replace('en.words4', 'en.story_w3');
    expect(await jugnu.sink.upload(other, kit.stream(kit.bytes(10)), {})).toEqual({ status: 404, error: 'not_found' });
    expect(filesUnder(path.join(dataDir, 'sessions', s.id, 'audio'))).toEqual([]);
  });

  test.each([
    ['a parent folder', (k) => k.replace('en.words4.webm', '../../../escape.webm')],
    ['a parent folder, encoded', (k) => k.replace('en.words4.webm', '..%2F..%2Fescape.webm')],
    ['another session by path', (k) => k.replace(/^jugnu\/[^/]+\//, 'jugnu/../other-session/')],
    ['an absolute path', () => '/etc/passwd'],
    ['a backslash path', (k) => k.replace('en.words4.webm', '..\\..\\escape.webm')],
    ['a null byte', (k) => `${k}\0.webm`],
    ['an extra folder', (k) => k.replace('en.words4.webm', 'sub/en.words4.webm')],
    ['nothing', () => ''],
    ['not a string', () => ({ key: 'x' })],
  ])('a path trick in the key (%s) is refused as bad_key and writes nothing anywhere', async (_, bend) => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    const before = filesUnder(dataDir).sort();
    expect(await jugnu.sink.upload(bend(pre.key), kit.stream(kit.bytes(10)), {})).toEqual({ status: 400, error: 'invalid', reason: 'bad_key' });
    expect(filesUnder(dataDir).sort()).toEqual(before);
    expect(fs.existsSync(path.join(path.dirname(dataDir), 'escape.webm'))).toBe(false);
  });

  test('a recording that says it is over the limit is refused before a byte is read', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), { contentLength: 26 * 1024 * 1024 })).toEqual({ status: 400, error: 'invalid', reason: 'too_large' });
  });

  test('a recording that turns out to be over the limit is cut off and nothing of it is kept', async () => {
    const { jugnu, dataDir } = kit.make({ extra: { maxAudioBytes: 1000 } });
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(pre.maxBytes).toBe(1000);
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(5000)), {})).toEqual({ status: 400, error: 'invalid', reason: 'too_large' });
    expect(filesUnder(path.join(dataDir, 'sessions', s.id, 'audio'))).toEqual([]);
    // the page asks again and sends a smaller one
    presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(900)), {})).toEqual({ bytes: 900 });
  });

  test('an empty upload, or one sent as something that is not audio, is refused', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), { contentType: 'text/html' })).toEqual({ status: 400, error: 'invalid', reason: 'wrong_type' });
    expect(await jugnu.sink.upload(pre.key, kit.stream(Buffer.alloc(0)), {})).toEqual({ status: 400, error: 'invalid', reason: 'empty' });
  });

  test('a key past its time is refused until the page asks again', async () => {
    let clock = Date.UTC(2031, 0, 5, 9, 0, 0);
    const { jugnu } = kit.make({ extra: { now: () => new Date(clock) } });
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    clock += 16 * 60 * 1000;
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), {})).toEqual({ status: 400, error: 'invalid', reason: 'expired' });
    presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), {})).toEqual({ bytes: 10 });
  });
});

describe('sink.register', () => {
  test('a recording that arrived is put on its task\'s row and waits to be marked', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.spoken('en.words4')] }));
    const { pre, up, reg } = await kit.sendRecording(jugnu, s.id, 'en.words4');
    expect(up).toEqual({ bytes: 2048 });
    expect(reg).toEqual({ scoring: 'later' });
    expect(kit.readRow(dataDir, s.id, 'en.words4')).toMatchObject({ audio_r2_key: pre.key, ai_status: 'failed', ai_reason: 'final:sa_score_later', ai_marks: null });
    expect(jugnu.sink.status(s.id)).toMatchObject({ audio: ['en.words4'], audioWaiting: [] });
  });

  test('the page also sends bytes and durationMs; they change nothing', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), {});
    expect(jugnu.sink.register(s.id, { taskId: 'en.words4', itemId: undefined, key: pre.key, bytes: 10, durationMs: 1234, anything: 'else' })).toEqual({ scoring: 'later' });
  });

  test('each spoken answer of a task is kept beside the others, one per question; sending one again replaces it', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    const a = await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: 'en.story_w3.q1' });
    const b = await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: 'en.story_w3.q2' });
    await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: 'en.story_w3.q1' });
    const row = kit.readRow(dataDir, s.id, 'en.story_comp_w3');
    expect(row.audio_r2_key).toBeNull();
    expect(row.audio_r2_keys).toEqual([{ i: 'en.story_w3.q2', key: b.pre.key }, { i: 'en.story_w3.q1', key: a.pre.key }]);
  });

  test('400 upload_missing: the page says it is there, but nothing was uploaded', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    const pre = presign(jugnu, s.id, { taskId: 'en.words4', mime: 'audio/webm', bytes: 10 });
    expect(jugnu.sink.register(s.id, { taskId: 'en.words4', key: pre.key })).toEqual({ status: 400, error: 'invalid', reason: 'upload_missing' });
  });

  test('400 not_your_upload: a key of another session, another task, or one made up', async () => {
    const { jugnu } = kit.make();
    const mine = kit.session(jugnu);
    const theirs = kit.session(jugnu);
    const other = await kit.sendRecording(jugnu, theirs.id, 'en.words4');
    expect(jugnu.sink.register(mine.id, { taskId: 'en.words4', key: other.pre.key })).toEqual({ status: 400, error: 'invalid', reason: 'not_your_upload' });
    const own = await kit.sendRecording(jugnu, mine.id, 'en.story_w3');
    expect(jugnu.sink.register(mine.id, { taskId: 'en.words4', key: own.pre.key })).toEqual({ status: 400, error: 'invalid', reason: 'not_your_upload' });
    expect(jugnu.sink.register(mine.id, { taskId: 'en.words4', key: 'made/up/key.webm' })).toEqual({ status: 400, error: 'invalid', reason: 'not_your_upload' });
    expect(jugnu.sink.register(mine.id, { taskId: 'en.words4' })).toEqual({ status: 400, error: 'invalid', reason: 'not_your_upload' });
  });

  test('400 already_scored: a task that has its marks keeps them and takes no new recording', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    const pre = presign(jugnu, s.id, { taskId: 'ma.discrimination2', mime: 'audio/webm', bytes: 10 });
    await jugnu.sink.upload(pre.key, kit.stream(kit.bytes(10)), {});
    expect(jugnu.sink.register(s.id, { taskId: 'ma.discrimination2', key: pre.key })).toEqual({ status: 400, error: 'invalid', reason: 'already_scored' });
    expect(kit.readRow(dataDir, s.id, 'ma.discrimination2')).toMatchObject({ audio_r2_key: null, ai_status: 'scored' });
  });

  test('bad ids are refused, each with its reason; an unknown session is not found', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    expect(jugnu.sink.register(s.id, { taskId: 'nope', key: 'k' })).toEqual({ status: 400, error: 'invalid', reason: 'bad_task' });
    expect(jugnu.sink.register(s.id, { taskId: 'en.words4', itemId: 'a b', key: 'k' })).toEqual({ status: 400, error: 'invalid', reason: 'bad_item' });
    expect(jugnu.sink.register(s.id, undefined)).toEqual({ status: 400, error: 'invalid', reason: 'bad_task' });
    expect(jugnu.sink.register('no-such-session', { taskId: 'en.words4', key: 'k' })).toEqual({ status: 404, error: 'not_found' });
  });
});

describe('sink.status and recordingFile', () => {
  test('status has the shape the page reads', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ events: [kit.ev(0, 'session_start'), kit.ev(1, 'voice')], results: [kit.tapped('ma.discrimination2'), kit.spoken('en.words4'), kit.spoken('en.story_w3')] }));
    await kit.sendRecording(jugnu, s.id, 'en.words4');
    expect(jugnu.sink.status(s.id)).toEqual({
      session: { id: s.id, status: 'in_progress', grade: 2, form: kit.FORM.en },
      block: 'full',
      lastSeq: 1,
      tasksDone: ['en.story_w3', 'en.words4', 'ma.discrimination2'],
      audio: ['en.words4'],
      audioWaiting: ['en.story_w3'],
    });
    expect(jugnu.sink.status('no-such-session')).toEqual({ status: 404, error: 'not_found' });
  });

  test('a task that cannot have a recording is not waited for', () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    jugnu.sink.batch(s.id, kit.batch({ results: [
      kit.spoken('en.words4', { stop_reason: 'skipped_end_section' }), kit.spoken('en.story_w3', { stop_reason: 'mic_unavailable' }),
      kit.spoken('en.letter_names5', { audio: 'not_kept' }), kit.spoken('ur.words4', { recorded: false }),
      { task_id: 'en.story_comp_w3', mode: 'oral', attempted: 0 },
    ] }));
    expect(jugnu.sink.status(s.id).audioWaiting).toEqual([]);
  });

  test('recordingFile gives the file of a registered recording, and nothing else', async () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu);
    await kit.sendRecording(jugnu, s.id, 'en.words4');
    await kit.sendRecording(jugnu, s.id, 'en.story_comp_w3', { itemId: 'en.story_w3.q1' });
    expect(jugnu.recordingFile(s.id, 'en.words4')).toBe(path.join(dataDir, 'sessions', s.id, 'audio', 'en.words4.webm'));
    expect(jugnu.recordingFile(s.id, 'en.story_comp_w3', 'en.story_w3.q1')).toBe(path.join(dataDir, 'sessions', s.id, 'audio', 'en.story_comp_w3__en.story_w3.q1.webm'));
    expect(jugnu.recordingFile(s.id, 'en.story_comp_w3', 'en.story_w3.q2')).toBeNull();
    expect(jugnu.recordingFile(s.id, 'en.story_w3')).toBeNull();
    expect(jugnu.recordingFile(s.id, '../../session')).toBeNull();
    expect(jugnu.recordingFile('no-such-session', 'en.words4')).toBeNull();
  });

  test('last-word-hint answers off unless a speech-to-text function was supplied', async () => {
    const { jugnu } = kit.make();
    const s = kit.session(jugnu);
    expect(await jugnu.sink.lastWordHint(s.id, { taskId: 'en.story_w3' })).toEqual({ off: true });
  });
});
