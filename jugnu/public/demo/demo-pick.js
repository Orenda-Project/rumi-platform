/**
 * Chooses the short test the demo runs, from whatever test file is loaded.
 *
 * A full test takes a child 30 minutes or more. The demo shows the three ways a child answers in about two minutes:
 *   read    one read-aloud task shown as letters, words or numbers one after another (in a real test: recorded)
 *   tap     one task where the child taps an answer (marked on the phone)
 *   type    one task where the child types a number (marked on the phone)
 *
 * Tasks are chosen by KIND, never by their id, so the demo keeps working when the starter test is replaced:
 *   pickDemo(testFile, { lang, core }) → { battery, picked: { read, tap, type }, roles: { taskId: role }, order: [taskId] }
 *     lang   the language Jugnu speaks ('en' | 'ur'); a read-aloud task in that language is preferred
 *     core   the runner (SAE.core in the browser, require('../sa/sa-core.js') in Node); it knows how each task is
 *            answered. Without it the task's own "response" field is read.
 *   battery is a copy of the test file that holds only the chosen tasks, each one cut short (CAPS): the runner takes
 *   it as it takes any test file. picked says what was chosen and what was cut, for the notes beside the phone.
 *
 * clipsOf(battery) → the voice clips that battery names. The demo's stage plays only clips named in the cut battery,
 * so this list is exactly what a static copy of the demo has to carry (jugnu/build-demo.js).
 *
 * Plain JavaScript with no dependencies: window.JugnuDemo.pick in the browser, module.exports under Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.JugnuDemo = root.JugnuDemo || {}; root.JugnuDemo.pick = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** How much of each task the demo keeps. A full task has up to 100 items and a 60-second clock. */
  var CAPS = Object.freeze({ read: 20, tap: 5, type: 3, other: 3, practice: 2, clock_s: 20 });

  /**
   * Lines of the test file that belong to parts the demo never runs, with the reason. They are left out of the cut
   * battery, so the stage cannot ask for their clips and a static copy does not have to carry them. Should a screen
   * ever want one of them, it falls back to its built-in words.
   */
  var LINES_NOT_IN_DEMO = Object.freeze({
    mic_check: 'the microphone is never opened',
    mic_check_ask: 'the microphone is never opened',
    mic_skip_say: 'the microphone is never opened',
    mic_skip_task: 'the microphone is never opened',
    mercy: 'needs the recorder, which the demo does not load',
    silence_repeat: 'needs the recorder, which the demo does not load',
    oral_practice: 'no spoken-answer task is chosen',
    oral_heard: 'no spoken-answer task is chosen',
    last_word: 'no story is chosen',
    r7_scroll: 'no story is chosen',
    keypad_warmup: 'the number-pad warm-up is left out to keep the demo short',
    warm_title: 'the tapping warm-up is left out to keep the demo short',
    voice_not_ready: 'the demo has no voice gate',
    coach_will_instruct: 'the demo is not coach-led',
    back_wait: 'said only by the game version',
    all_done: 'said only by the game version',
    section_urdu: 'the screens never say the section lines by name',
    section_english: 'the screens never say the section lines by name',
    section_maths: 'the screens never say the section lines by name',
  });

  var AUDIO_RX = /\.(mp3|m4a|aac|ogg|opus|webm|wav)$/i;

  function has(o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function num(x) { return typeof x === 'number' && isFinite(x) && x > 0 ? x : null; }

  /** How the child answers a task: tap, keypad, keyboard, record or oral. */
  function modeOf(task, core) {
    if (core && typeof core.normalize === 'function') {
      try { return core.normalize({ tasks: [task] }).tasks[0].mode || null; } catch (_) { /* read the field below */ }
    }
    var m = task.response || task.mode || null;
    return m === 'both' ? 'tap' : m;
  }

  /** What a read-aloud task shows, one after another: its grid, or what each item shows. */
  function cellsOf(task) {
    if (Array.isArray(task.grid) && task.grid.length) return task.grid.map(String);
    return (task.items || []).map(function (it) {
      if (!it) return null;
      return it.show != null ? it.show : (it.label != null ? it.label : it.target);
    }).filter(function (x) { return x != null; }).map(String);
  }

  function clockOf(task) { return num(task.time_limit_s) || num(task.timed_s); }

  /** True when no item of the task needs a sound of its own: the child can answer with the sound off. */
  function silentItems(task) {
    return (task.items || []).every(function (it) { return it && !it.say && !it.prompt && !it.prompt_audio; });
  }

  /** A read-aloud task the demo can show: recorded in a real test, not a story, shown as cells. */
  function isRead(task, mode) {
    if (mode !== 'record' || task.passage) return false;
    var grid = Array.isArray(task.grid) && task.grid.length > 0;
    return grid || (task.present === 'one_at_a_time' && cellsOf(task).length > 0);
  }

  /** A tap task the demo can show: every item is a choice among tiles (not a tap on a story's word). */
  function isTap(task, mode) {
    if (mode !== 'tap' || task.kind === 'mcq' || task.howto === true) return false;
    var items = task.items || [];
    return items.length > 0 && items.every(function (it) { return it && Array.isArray(it.options) && it.options.length >= 2; });
  }

  function isType(task, mode) { return (mode === 'keypad' || mode === 'keyboard') && (task.items || []).length > 0; }

  /** The best of the candidates: the highest score wins, and the test file's own order breaks a tie. */
  function best(list, score) {
    var top = null, topScore = -Infinity;
    list.forEach(function (t) {
      var s = score(t);
      if (s > topScore) { top = t; topScore = s; }
    });
    return top;
  }

  /** A copy of the task, cut short for the demo. */
  function cut(task, role) {
    var t = clone(task);
    var n = CAPS[role] || CAPS.other;
    if (Array.isArray(t.grid)) t.grid = t.grid.slice(0, n);
    if (Array.isArray(t.items)) t.items = t.items.slice(0, n);
    if (Array.isArray(t.practice)) t.practice = t.practice.slice(0, CAPS.practice);
    ['time_limit_s', 'timed_s'].forEach(function (k) { if (num(t[k]) && t[k] > CAPS.clock_s) t[k] = CAPS.clock_s; });
    // The task this one waits on (a second level of sums, say) is not in the demo, so it must not wait.
    delete t.depends_on;
    return t;
  }

  /** What was chosen and what was cut, in the words the notes need. */
  function describe(task, cutTask, role, mode) {
    var stop = task.stop || {};
    var isCells = role === 'read';
    return {
      id: task.id,
      role: role,
      mode: mode,
      kind: task.kind || null,
      lang: typeof task.lang === 'string' ? task.lang : null,
      title: task.title || null,
      direction: task.direction || null,
      items: isCells ? cellsOf(cutTask).length : (cutTask.items || []).length,
      full_items: isCells ? cellsOf(task).length : (task.items || []).length,
      practice: (cutTask.practice || []).length,
      practice_modelled: (cutTask.practice || []).some(function (p) { return p && Array.isArray(p.model) && p.model.length > 0; }),
      clock_s: clockOf(cutTask),
      full_clock_s: clockOf(task),
      stop: {
        consecutive_errors: num(stop.consecutive_errors) || (stop.type === 'consecutive_errors' ? num(stop.n) : null),
        first_line_n: num(stop.first_line_n) || (stop.type === 'first_row' ? num(stop.n) : null),
        first_line_min_correct: num(stop.first_line_n) || stop.type === 'first_row' ? (num(stop.first_line_min_correct) || 1) : null,
      },
      one_at_a_time: isCells && task.present === 'one_at_a_time',
      cells: isCells ? cellsOf(cutTask) : null,
    };
  }

  function pickDemo(testFile, opts) {
    var o = opts || {};
    var lang = o.lang === 'ur' ? 'ur' : 'en';
    var tasks = testFile && Array.isArray(testFile.tasks) ? testFile.tasks.filter(function (t) { return t && typeof t.id === 'string'; }) : [];
    var modes = {};
    tasks.forEach(function (t) { modes[t.id] = modeOf(t, o.core || null); });
    function ofKind(test) { return tasks.filter(function (t) { return test(t, modes[t.id]); }); }

    var chosen = {
      // Reading in the language Jugnu speaks comes first; any read-aloud task will do.
      read: best(ofKind(isRead), function (t) { return t.lang === lang ? 1 : 0; }),
      // A tap task that needs no sound per item works with the sound off; then one in Jugnu's language or in none.
      tap: best(ofKind(isTap), function (t) { return (silentItems(t) ? 2 : 0) + (t.lang === lang || typeof t.lang !== 'string' ? 1 : 0); }),
      // A number pad before a letter keyboard; a task that stands on its own before one that waits on another.
      type: best(ofKind(isType), function (t) { return (modes[t.id] === 'keypad' ? 2 : 0) + (t.depends_on ? 0 : 1); }),
    };

    var plan = ['read', 'tap', 'type'].filter(function (r) { return chosen[r]; }).map(function (r) { return { role: r, task: chosen[r] }; });
    // A test file with none of the three kinds still runs: its first tasks, cut short.
    if (!plan.length) plan = tasks.slice(0, 3).map(function (t) { return { role: 'other', task: t }; });

    var out = {};
    for (var k in testFile) if (has(testFile, k)) out[k] = testFile[k];
    // These name tasks that are not in the cut.
    delete out.blocks; delete out.block_names; delete out.full;
    out.battery_id = String((testFile && testFile.battery_id) || 'test') + '#demo';
    out.lines = {};
    for (var name in (testFile && testFile.lines) || {}) {
      if (has(testFile.lines, name) && !has(LINES_NOT_IN_DEMO, name)) out.lines[name] = testFile.lines[name];
    }

    var picked = { read: null, tap: null, type: null };
    var roles = {};
    out.tasks = plan.map(function (p) {
      var c = cut(p.task, p.role);
      roles[p.task.id] = p.role;
      var info = describe(p.task, c, p.role, modes[p.task.id]);
      if (p.role !== 'other') picked[p.role] = info;
      return c;
    });
    return { battery: out, picked: picked, roles: roles, order: out.tasks.map(function (t) { return t.id; }) };
  }

  /** Every voice clip a battery names (paths as written in the test file, relative to the folder that holds sa/). */
  function clipsOf(battery) {
    var seen = {}, out = [];
    (function walk(x) {
      if (typeof x === 'string') {
        // a path inside this site only: never a full address
        if (AUDIO_RX.test(x) && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(x) && x.indexOf('..') < 0 && !seen[x]) { seen[x] = true; out.push(x); }
        return;
      }
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (x && typeof x === 'object') for (var k in x) if (has(x, k)) walk(x[k]);
    }(battery));
    return out.sort();
  }

  return { CAPS: CAPS, LINES_NOT_IN_DEMO: LINES_NOT_IN_DEMO, pickDemo: pickDemo, clipsOf: clipsOf, cellsOf: cellsOf, modeOf: modeOf };
}));
