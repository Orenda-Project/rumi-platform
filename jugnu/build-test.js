#!/usr/bin/env node
'use strict';
/**
 * Builds the test the child's page loads from the editable content in jugnu/content/.
 *
 *   node jugnu/build-test.js            build, check, and write the files
 *   node jugnu/build-test.js --check    build in memory and compare with the files already there (writes nothing)
 *   node jugnu/build-test.js --missing  list every line that has no recorded clip, with the file name it would take
 *   node jugnu/build-test.js --texts    print every line Jugnu says, as JSON (language, words, file name, clip or null)
 *
 * The same content always gives the same files, byte for byte. See jugnu/docs/ADD_YOUR_OWN_ITEMS.md.
 */
const fs = require('fs');
const path = require('path');
const { build, ContentError, JUGNU } = require('./lib-content/build');

const args = new Set(process.argv.slice(2));
const say = (s) => process.stdout.write(`${s}\n`);

function main() {
  if (args.has('--help') || args.has('-h')) {
    say(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 12).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
    return 0;
  }
  let out;
  try { out = build(); } catch (e) {
    if (!(e instanceof ContentError)) throw e;
    process.stderr.write(`\nThe test was NOT built. ${e.problems.length === 1 ? 'One thing needs fixing' : `${e.problems.length} things need fixing`}:\n\n`);
    for (const p of e.problems) process.stderr.write(`  - ${p}\n`);
    process.stderr.write('\nFix the content file named above, then run the builder again.\n');
    return 1;
  }
  if (args.has('--texts')) { say(JSON.stringify(out.texts, null, 1)); return 0; }
  if (args.has('--missing')) {
    for (const m of out.missing) say(`${m.needed === 'yes' ? 'NEEDED  ' : 'optional'}  ${m.file}  ${m.lang}  ${JSON.stringify(m.text)}`);
    say(`\n${out.missing.length} lines have no recorded clip (${out.summary.missing_needed} of them needed).`);
    return 0;
  }
  const names = Object.keys(out.files).sort();
  if (args.has('--check')) {
    const differs = names.filter((n) => {
      let have = null;
      try { have = fs.readFileSync(path.join(JUGNU, n), 'utf8'); } catch (_) { have = null; }
      return have !== out.files[n];
    });
    if (differs.length) {
      process.stderr.write(`The built files do not match the content. Run "node jugnu/build-test.js" and keep the result:\n${differs.map((n) => `  - jugnu/${n}`).join('\n')}\n`);
      return 1;
    }
    say(`ok: ${names.length} built files match the content.`);
    return 0;
  }
  for (const n of names) {
    const file = path.join(JUGNU, n);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, out.files[n]);
  }
  say('Built the test:');
  for (const t of out.summary.tasks) say(`  ${t.id.padEnd(20)} ${String(t.items).padStart(3)} items${t.practice ? `, ${t.practice} practice` : ''}`);
  say('');
  for (const n of names) say(`  wrote jugnu/${n}  (${Buffer.byteLength(out.files[n])} bytes)`);
  say('');
  say(`Recorded clips used: ${out.summary.clips_named} of ${out.summary.clips_on_disk} in jugnu/public/sa/.`);
  if (out.summary.clips_unused.length) say(`Clips no line uses any more (safe to delete): ${out.summary.clips_unused.join(', ')}`);
  if (out.missing.length) {
    say(`Lines with no recorded clip: ${out.missing.length}. The phone's own voice says them when it has one; they are listed in jugnu/content/clips-missing.json.`);
    const must = out.missing.filter((m) => m.needed === 'yes');
    if (must.length) {
      say(`${must.length} of them NEED a voice (the words are not on the screen). To record one, save the mp3 under jugnu/public/sa/ with this name:`);
      for (const m of must) say(`  ${m.file}   ${JSON.stringify(m.text)}`);
    }
  }
  return 0;
}

process.exitCode = main();
