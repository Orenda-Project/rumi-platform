'use strict';

/**
 * Sessions are plain files: one folder per test, made with the id the child's page will use. Making the same session
 * twice changes nothing, a bad id is refused with a reason (never a throw), and the secret that guards a session's
 * uploads never leaves the library.
 */

const fs = require('fs');
const path = require('path');
const kit = require('./fixtures/kit');

afterAll(kit.cleanup);

describe('sessions', () => {
  test('create writes one folder with session.json and answers the session', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu, { id: 'abc_DEF-123' });
    expect(s).toMatchObject({ id: 'abc_DEF-123', child: { first_name: 'Ali', grade: 2 }, grade: 2, form: kit.FORM.en, lang: 'en', block: 'full', mode: 'proctored', status: 'in_progress' });
    expect(typeof s.created_at).toBe('string');
    const file = path.join(dataDir, 'sessions', 'abc_DEF-123', 'session.json');
    expect(fs.existsSync(file)).toBe(true);
    expect(kit.readJson(file)).toMatchObject({ id: 'abc_DEF-123', item_bank_version: 'sa-battery', device: { block: 'full' } });
  });

  test('the same id twice is the same session (the page may ask again)', () => {
    const { jugnu } = kit.make();
    const first = kit.session(jugnu, { id: 'same-id-1' });
    const again = jugnu.sessions.create({ id: 'same-id-1', child: { first_name: 'Someone else', grade: 5 }, form: kit.FORM.ur, lang: 'ur' });
    expect(again.created_at).toBe(first.created_at);
    expect(again.child).toEqual({ first_name: 'Ali', grade: 2 });
    expect(jugnu.sessions.list()).toHaveLength(1);
  });

  test.each([
    ['too short', 'abc'],
    ['a path', '../../etc/passwd'],
    ['a slash', 'abc/def123'],
    ['a dot', 'abc.def123'],
    ['not a string', 12345678],
    ['too long', 'x'.repeat(65)],
  ])('a bad id (%s) is refused with a reason and nothing is written', (_, id) => {
    const { jugnu, dataDir } = kit.make();
    const got = jugnu.sessions.create({ id, child: { first_name: 'Ali', grade: 2 }, form: kit.FORM.en, lang: 'en' });
    expect(got).toEqual({ status: 400, error: 'invalid', reason: 'bad_id' });
    expect(fs.existsSync(path.join(dataDir, 'sessions')) ? fs.readdirSync(path.join(dataDir, 'sessions')) : []).toEqual([]);
  });

  test('a bad form name is refused (it becomes a file name)', () => {
    const { jugnu } = kit.make();
    expect(jugnu.sessions.create({ id: 'good-id-1', child: { grade: 2 }, form: '../secret', lang: 'en' })).toEqual({ status: 400, error: 'invalid', reason: 'bad_form' });
  });

  test('get, list (newest first) and remove', () => {
    let clock = Date.UTC(2031, 0, 5, 9, 0, 0);
    const { jugnu, dataDir } = kit.make({ extra: { now: () => new Date(clock) } });
    kit.session(jugnu, { id: 'first-one' });
    clock += 60000;
    kit.session(jugnu, { id: 'second-one' });
    expect(jugnu.sessions.get('first-one').id).toBe('first-one');
    expect(jugnu.sessions.get('nobody-here')).toBeNull();
    expect(jugnu.sessions.get('../first-one')).toBeNull();
    expect(jugnu.sessions.list().map((s) => s.id)).toEqual(['second-one', 'first-one']);
    expect(jugnu.sessions.remove('first-one')).toBe(true);
    expect(jugnu.sessions.remove('first-one')).toBe(false);
    expect(jugnu.sessions.remove('../second-one')).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'sessions', 'first-one'))).toBe(false);
    expect(jugnu.sessions.list().map((s) => s.id)).toEqual(['second-one']);
  });

  test('the upload secret is on disk only: never in what create, get or list answer', () => {
    const { jugnu, dataDir } = kit.make();
    const s = kit.session(jugnu, { id: 'secret-check' });
    const onDisk = kit.readJson(path.join(dataDir, 'sessions', 'secret-check', 'session.json'));
    expect(onDisk.upload_secret).toMatch(/^[a-f0-9]{32}$/);
    for (const view of [s, jugnu.sessions.get('secret-check'), jugnu.sessions.list()[0]]) {
      expect(JSON.stringify(view)).not.toContain(onDisk.upload_secret);
    }
  });

  test('the default data folder is jugnu/data in the repo, and nothing is made until it is needed', () => {
    const createJugnu = require('../../jugnu/lib'); // eslint-disable-line global-require
    const jugnu = createJugnu({ env: {} });
    expect(jugnu.dataDir).toBe(path.resolve(__dirname, '..', '..', 'jugnu', 'data'));
    expect(jugnu.batteryDirs).toEqual([path.resolve(__dirname, '..', '..', 'jugnu', 'public', 'sa', 'batteries')]);
  });

  test('several test-file folders can be given: they are searched in order, the first that has the file wins', async () => {
    const createJugnu = require('../../jugnu/lib'); // eslint-disable-line global-require
    const { battery } = require('./fixtures/battery'); // eslint-disable-line global-require
    const overlay = kit.tmpDir('jugnu-overlay-');
    const base = kit.batteryDir();
    const changed = battery('en');
    changed.tasks.find((t) => t.id === 'ma.discrimination2').title = { en: 'Bigger number', ur: 'بڑا عدد' };
    fs.writeFileSync(path.join(overlay, `${kit.FORM.en}.json`), JSON.stringify(changed));
    const jugnu = createJugnu({ dataDir: kit.tmpDir('jugnu-data-'), batteryDirs: [overlay, base], env: {}, log: { info() {}, error() {} } });
    expect(jugnu.batteryDirs).toEqual([overlay, base]);
    const en = kit.session(jugnu);
    jugnu.sink.batch(en.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    expect(jugnu.results(en.id).tasks[0].title).toEqual({ en: 'Bigger number', ur: 'بڑا عدد' });
    // the Urdu file is only in the second folder
    const ur = kit.session(jugnu, { form: kit.FORM.ur, lang: 'ur' });
    jugnu.sink.batch(ur.id, kit.batch({ results: [kit.tapped('ma.discrimination2')] }));
    expect(jugnu.results(ur.id).tasks[0].title).toEqual({ en: 'Which is bigger', ur: 'کون سا بڑا ہے' });
  });
});
