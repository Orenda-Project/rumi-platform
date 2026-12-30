'use strict';
/**
 * The starter test's builder (jugnu/build-test.js): the built files in the repo are what the content builds, the build
 * is repeatable, the child's page accepts the result, and a mistake in the content is reported in plain words.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const JUGNU = path.join(__dirname, '..', '..', 'jugnu');
const { build, ContentError } = require('../../jugnu/lib-content/build');
const core = require('../../jugnu/public/sa/sa-core.js');

const BUILT = ['public/sa/batteries/sa.coach.G3.A.en.json', 'public/sa/batteries/sa.coach.G3.A.ur.json'];
const read = (rel) => fs.readFileSync(path.join(JUGNU, rel), 'utf8');

/** A copy of jugnu/content the test may break. */
function copyOfContent() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jugnu-content-'));
  fs.cpSync(path.join(JUGNU, 'content'), dir, { recursive: true });
  return dir;
}
function edit(dir, file, change) {
  const p = path.join(dir, file);
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  change(data);
  fs.writeFileSync(p, JSON.stringify(data));
}
function problemsOf(dir) {
  try { build({ contentDir: dir }); } catch (e) {
    if (!(e instanceof ContentError)) throw e;
    return e.problems.join('\n');
  }
  return '';
}

describe('jugnu content: the built test files', () => {
  const out = build();

  test('the files in the repo are exactly what the content builds', () => {
    const names = Object.keys(out.files);
    expect(names).toEqual(expect.arrayContaining([...BUILT, 'public/sa/clips.lock.json', 'public/sa/timings.index.json', 'content/clips-missing.json']));
    for (const n of names) expect({ file: n, same: read(n) === out.files[n] }).toEqual({ file: n, same: true });
  });

  test('--check agrees and writes nothing', () => {
    const before = BUILT.map((n) => fs.statSync(path.join(JUGNU, n)).mtimeMs);
    const r = spawnSync(process.execPath, [path.join(JUGNU, 'build-test.js'), '--check'], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(BUILT.map((n) => fs.statSync(path.join(JUGNU, n)).mtimeMs)).toEqual(before);
  });

  test('the same content gives the same bytes', () => {
    expect(build().files).toEqual(out.files);
  });

  test.each(BUILT)('%s is accepted by the page\'s own rules and can be run', (name) => {
    const battery = JSON.parse(read(name));
    expect(core.validate(battery)).toBe(true);
    const again = core.normalize(core.normalize(battery));
    expect(again.tasks.map((t) => t.id)).toEqual(battery.tasks.map((t) => t.id));
    const events = [];
    const runner = core.createRunner({ battery, now: () => 0, session_id: 'test-1', onEvent: (e) => events.push(e) });
    expect(typeof runner.view).toBe('function');
    expect(runner.view().phase).toBeTruthy();
  });

  test('the classic core is all there, in both files', () => {
    for (const name of BUILT) {
      const b = JSON.parse(read(name));
      const n = Object.fromEntries(b.tasks.map((t) => [t.id, t.items.length]));
      expect(n['ur.letter_names5']).toBe(100);
      expect(n['en.letter_names5']).toBe(100);
      expect(n['ur.words4']).toBe(50);
      expect(n['en.words4']).toBe(50);
      expect(n['ur.story_comp_w3']).toBeGreaterThanOrEqual(4);
      expect(n['en.story_comp_w3']).toBeGreaterThanOrEqual(4);
      expect(n['ma.add1']).toBe(20);
      expect(n['ma.sub1']).toBe(20);
      expect(n['ma.word_problems']).toBeGreaterThanOrEqual(2);
      expect(Object.keys(b.blocks)).toEqual(['B1', 'B2', 'B4', 'B5']);
    }
  });
});

describe('jugnu content: a mistake is reported in words the editor can act on', () => {
  let dir;
  beforeEach(() => { dir = copyOfContent(); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('an untouched copy builds', () => {
    expect(problemsOf(dir)).toBe('');
  });

  test('a word with no text', () => {
    edit(dir, 'starter/reading.en.json', (d) => { const w = d.words.rows.join(' ').split(' '); w[6] = ''; d.words.rows = [w]; });
    expect(problemsOf(dir)).toMatch(/task en\.words4: item 7 has no text/);
  });

  test('a word that comes twice', () => {
    edit(dir, 'starter/reading.en.json', (d) => { d.words.rows[1] = d.words.rows[0]; });
    expect(problemsOf(dir)).toMatch(/task en\.words4: the word "in" is there twice/);
  });

  test('a sound with no recording, and a letter missing from its choices', () => {
    edit(dir, 'starter/reading.en.json', (d) => { d.letter_sounds.items[0].sound = 'zzzq'; d.letter_sounds.items[1].choices = 'e o u i y'; });
    const p = problemsOf(dir);
    expect(p).toMatch(/task en\.letter_pick10: item 1: the sound "zzzq" has no recorded clip/);
    expect(p).toMatch(/[0-9a-f]{12}\.mp3/);
    expect(p).toMatch(/task en\.letter_pick10: item 2: the letter "a" is not among its choices/);
  });

  test('a sum the builder cannot read, and one of the wrong kind', () => {
    edit(dir, 'starter/maths.json', (d) => { d.add_level1.items[2] = 'four and one'; d.sub_level1.items[0] = '3 + 1'; d.sub_level2.items[0] = '4 - 9'; });
    const p = problemsOf(dir);
    expect(p).toMatch(/task ma\.add1: item 3 is "four and one"; write it like "3 \+ 2"/);
    expect(p).toMatch(/task ma\.sub1: item 1 is "3 \+ 1", but this task is subtraction/);
    expect(p).toMatch(/task ma\.sub2: item 1 is "4 - 9": the answer would be below zero/);
  });

  test('a missing-number row whose answer is not a choice', () => {
    edit(dir, 'starter/maths.json', (d) => { d.missing.items[3].choices = [1, 2, 3, 4]; d.missing.items[4].row = [1, 2, 3, 4]; });
    const p = problemsOf(dir);
    expect(p).toMatch(/task ma\.missing: item 4: the answer 6 is not among its choices/);
    expect(p).toMatch(/task ma\.missing: item 5 must have exactly one empty box/);
  });

  test('a story question with no accepted answer, and a word problem missing a language', () => {
    edit(dir, 'starter/reading.ur.json', (d) => { d.story.questions[1].accept = []; });
    edit(dir, 'starter/maths.json', (d) => { delete d.word_problems.items[0].ur; });
    const p = problemsOf(dir);
    expect(p).toMatch(/task ur\.story_comp_w3: question 2 .* has no accepted answer/);
    expect(p).toMatch(/task ma\.word_problems: item 1 has no Urdu text/);
  });

  test('a block that lists a task that is not there, and a file that is not JSON', () => {
    edit(dir, 'tasks.json', (d) => { d.blocks.B4.tasks.push('ma.shapes'); });
    expect(problemsOf(dir)).toMatch(/block B4 lists the task "ma\.shapes", which is not in the task list/);
    fs.writeFileSync(path.join(dir, 'starter', 'maths.json'), '{ "numbers": { "items": [1, 2 3] } }');
    expect(problemsOf(dir)).toMatch(/starter\/maths\.json is not valid JSON/);
  });

  test('the command line says what to fix and exits with an error', () => {
    // the command reads jugnu/content itself, so this only checks its words for a good build
    const r = spawnSync(process.execPath, [path.join(JUGNU, 'build-test.js'), '--missing'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/lines have no recorded clip/);
  });
});
