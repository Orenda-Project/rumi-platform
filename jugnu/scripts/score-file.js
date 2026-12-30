#!/usr/bin/env node
'use strict';

/**
 * Marks one audio file as one task of a test, from the command line: a quick way to hear what the model makes of a
 * recording, to try a different model, or to check a new test file's items before a child sees them.
 *
 *   node jugnu/scripts/score-file.js <audio file> --task en.words4
 *
 *   --task <id>        the task the recording is of, as named in the test file (en.letter_names5, ur.story_w3 …)
 *   --form <name>      the test file, without ".json" (default: the first one in jugnu/public/sa/batteries)
 *   --grade <n>        the child's grade, 1 to 5 (default 3); the letters and words prompts mention it
 *   --reached <n>      how many items the child got to, for a task shown one item at a time (default: as heard)
 *   --seconds <s>      the time the child used, for a timed task (default: the whole minute)
 *   --last-word <n>    for a story: the number of the last word the child read (default: as heard)
 *   --dry-run          do everything except ask the model: shows the prompt and the clip that would be sent
 *   --json             print the whole marks object
 *
 * Needs ffmpeg, and OPENROUTER_API_KEY in the environment (not for --dry-run). Each run is one model call for a list,
 * a story or a set of sums. The recording never leaves this computer except as the clip sent to the model.
 */

const fs = require('fs');
const path = require('path');
const createJugnu = require('../lib');

function parse(argv) {
  const a = { file: null, task: null, form: null, grade: 3, reached: null, seconds: null, lastWord: null, dry: false, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const x = argv[i];
    const next = () => { i += 1; return argv[i]; };
    if (x === '--help' || x === '-h') a.help = true;
    else if (x === '--dry-run') a.dry = true;
    else if (x === '--json') a.json = true;
    else if (x === '--task') a.task = next();
    else if (x === '--form') a.form = next();
    else if (x === '--grade') a.grade = Number(next());
    else if (x === '--reached') a.reached = Number(next());
    else if (x === '--seconds') a.seconds = Number(next());
    else if (x === '--last-word') a.lastWord = Number(next());
    else if (!x.startsWith('--') && !a.file) a.file = x;
    else a.unknown = x;
  }
  return a;
}

const usage = () => fs.readFileSync(__filename, 'utf8').split('\n').slice(4, 21).map((l) => l.replace(/^ \*\/?( |$)/, '')).join('\n');

function firstForm(dirs) {
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch (_) { names = []; }
    if (names.length) return names[0].slice(0, -5);
  }
  return null;
}

async function main() {
  const a = parse(process.argv.slice(2));
  if (a.help || !a.file || !a.task || a.unknown) {
    if (a.unknown) console.error(`Unknown option: ${a.unknown}\n`);
    console.log(usage());
    process.exit(a.help ? 0 : 2);
  }
  const file = path.resolve(a.file);
  if (!fs.existsSync(file)) { console.error(`No such file: ${a.file}`); process.exit(2); }

  const seen = [];
  // --dry-run: a stand-in for the model that keeps what it was asked and answers nothing
  const dry = a.dry ? { chatJSON: async (call) => { seen.push(call); return { json: null, cost: 0, seconds: 0, error: 'dry_run' }; } } : {};
  const jugnu = createJugnu({ scoring: dry });
  const form = a.form || firstForm(jugnu.batteryDirs);
  if (!form) { console.error(`No test file found in ${jugnu.batteryDirs.join(', ')}. Pass --form.`); process.exit(2); }

  const st = jugnu.scoring.status();
  if (!st.ready) {
    console.error(`Cannot mark: ${st.off ? 'marking is switched off (JUGNU_SCORING)' : `missing ${st.missing.join(' and ')}`}.`);
    if (st.missing.includes('ffmpeg')) console.error('Install ffmpeg, or set FFMPEG_PATH to where it is.');
    if (st.missing.includes('OPENROUTER_API_KEY')) console.error('Set OPENROUTER_API_KEY, or use --dry-run to see what would be sent.');
    process.exit(1);
  }

  const result = {
    ...(a.reached > 0 ? { cells: Array.from({ length: a.reached }, (_, i) => ({ i })) } : {}),
    ...(a.seconds > 0 ? { time_used_ms: Math.round(a.seconds * 1000) } : {}),
    ...(a.lastWord > 0 ? { last_word_index: a.lastWord - 1 } : {}),
  };
  const got = await jugnu.scoring.scoreFile({ file, taskId: a.task, form, grade: Number.isInteger(a.grade) ? a.grade : 3, result });

  if (a.dry) {
    if (!seen.length) { console.log(`Nothing would be sent: ${got.reason || 'no model call for this task'}.`); process.exit(got.reason === 'task_not_in_bank' ? 1 : 0); }
    seen.forEach((call, k) => {
      const clip = call.audio ? Buffer.from(call.audio.data, 'base64') : null;
      console.log(`--- call ${k + 1} of ${seen.length}: model ${call.model}${clip ? `, clip ${clip.length} bytes (${call.audio.format})` : ', no clip'} ---`);
      console.log(call.prompt);
    });
    return;
  }
  if (!got.ok) {
    const why = got.reason === 'task_not_in_bank' ? `the test file "${form}" has no task "${a.task}"` : `${got.reason}${got.detail ? ` (${got.detail})` : ''}`;
    console.error(`Not marked: ${why}.`);
    const err = (got.calls || []).map((c) => c.error).filter(Boolean)[0];
    if (err) console.error(`The model call said: ${err}`);
    process.exit(1);
  }
  if (a.json) { console.log(JSON.stringify(got.marks, null, 2)); return; }

  const m = got.marks;
  const numbers = Object.entries(m).filter(([, v]) => typeof v === 'number' || v === null).map(([k, v]) => `${k} ${v}`).join(', ');
  console.log(`${m.task}  (${m.detail.kind}${m.detail.subtask ? `, ${m.detail.subtask}` : ''})`);
  console.log(`  ${numbers}`);
  if (m.detail.stopped_by_rule) console.log('  stopped early by rule');
  for (const it of m.detail.items) {
    const label = it.ref != null ? it.ref : it.id;
    console.log(`  ${String(it.i).padStart(3)}  ${String(label).padEnd(18)} ${String(it.verdict).padEnd(12)} ${it.heard ? `heard "${it.heard}"` : ''}`);
  }
  console.log(`  model ${m.model_versions.counts}, ${m.meta.calls.length} call(s), ${m.meta.seconds} s, cost $${m.meta.cost_usd}`);
}

main().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
