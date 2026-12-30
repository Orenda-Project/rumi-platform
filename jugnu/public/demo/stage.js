/**
 * The demo's stage: the screens of a real test, run inside the demo page's phone frame.
 *
 * It loads three files of the real test and nothing else: the runner (sa-core.js), Jugnu's voice (sa-voice.js) and
 * the screens (sa-ui.js). The files that record, keep and send a child's answers are not loaded, so on this page the
 * microphone is never opened, nothing is written to the browser and nothing leaves it. A read-aloud task still walks
 * through its screens; where a real test would start and stop the recorder, the stage only tells the demo page.
 *
 * The test it runs is a short cut of the test file in ../sa/batteries (demo-pick.js chooses the tasks), in coach
 * mode: the hand-over screen first, the coach's press-and-hold corner, the hand-back screen at the end.
 *
 *   stage.html?form=<test id, default sa.coach.G3.A>
 *
 * The demo page (the parent window) and the stage talk with messages, same site only:
 *   stage → page  { type: 'jugnu-demo:<name>', … }
 *     prepared   the test files were read: { form, langs, tests: { en|ur: { grades, tasks, parts, picked, order, gated } } }
 *     state      a screen was drawn: { phase, task_id, role, mode, first, item_index, items_n, cell_index, cells_n,
 *                time_limit_s, coach_menu, lang }
 *     recording  { on, task_id }: a real test would be recording now (on) or has just stopped (off)
 *     handback   the coach took the phone back: { results: [{ task_id, role, mode, attempted, correct, … }] }
 *     stopped    the stage is empty again (after restart)
 *     error      { message }
 *   page → stage  { type: 'jugnu-demo:cmd', cmd, … }
 *     start { lang, name }   begin a test in the language Jugnu speaks
 *     advance                pass the screen on show: hand-over → hello; hello and sound check → the first task;
 *                            a task's explanation and practice → its Ready screen
 *     end_task               the coach's "End this task", then on to the next one
 *     hold                   press the coach's corner for the 3 seconds a coach would
 *     unlock                 leave the hand-back screen at once
 *     mute { on }            Jugnu's voice off or on
 *     restart                clear the stage
 *     hello                  say again what the test files hold (answered: prepared)
 *
 * Opened on its own (not in the demo page), it starts at once: stage.html?lang=en|ur. window.__sae holds the runner,
 * the screens, the voice and the events of the run, for checking by hand.
 */
(function () {
  'use strict';

  var SAE = window.SAE;
  var pick = window.JugnuDemo.pick;
  var root = document.getElementById('sae-root');
  var sayEl = document.getElementById('stage-say');
  var q = new URLSearchParams(location.search);
  // The same name the coach's server reads from the batteries folder: sa.coach.<form>[.<set>], one file per language.
  var FORM_RX = /^sa\.coach\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?$/;
  var form = FORM_RX.test(q.get('form') || '') ? q.get('form') : 'sa.coach.G3.A';
  var LANGS = ['en', 'ur'];
  var page = window.parent !== window ? window.parent : null;

  var files = {};      // lang → Promise<test file>
  var run = null;      // the test on the stage: { runner, view, voice, lang, roles, events }
  var muted = false;
  var menuOpen = false;
  var token = 0;       // bumps at every start and restart, so a start that finishes late is dropped

  function post(name, body) {
    if (!page) return;
    var msg = { type: 'jugnu-demo:' + name };
    for (var k in body || {}) if (Object.prototype.hasOwnProperty.call(body, k)) msg[k] = body[k];
    page.postMessage(msg, location.origin);
  }

  function say(words) {
    sayEl.textContent = words || '';
    sayEl.hidden = !words;
  }

  /** The test file for a language (addresses here are read from ../sa/, the page's base). */
  function load(lang) {
    if (!files[lang]) {
      files[lang] = fetch('batteries/' + form + '.' + lang + '.json').then(function (r) {
        if (!r.ok) throw new Error('The test file ' + form + '.' + lang + '.json was not found.');
        return r.json();
      });
      files[lang].catch(function () { /* told to the page by whoever asked */ });
    }
    return files[lang];
  }

  /** What the coach's start page shows about a test: its grades and the parts a coach can pick. */
  function about(file, lang) {
    var cut = pick.pickDemo(file, { lang: lang, core: SAE.core });
    var names = file.block_names || {};
    var parts = Object.keys(file.blocks || {}).map(function (id) {
      return { id: id, name: (names[id] && names[id].en) || id, tasks: (file.blocks[id] || []).length };
    });
    return {
      grades: Array.isArray(file.grades) ? file.grades : [], tasks: (file.tasks || []).length, parts: parts, picked: cut.picked, order: cut.order,
      // the test file can make Next wait until Jugnu has finished speaking: the notes mention it when it does
      gated: !!(file.ui && file.ui.audio_gated_next === true),
    };
  }

  function prepare() {
    var tests = {};
    return Promise.all(LANGS.map(function (lang) {
      return load(lang).then(function (file) { tests[lang] = about(file, lang); }, function () { /* no test in this language */ });
    })).then(function () {
      var langs = LANGS.filter(function (l) { return tests[l] && tests[l].order.length; });
      if (!langs.length) throw new Error('No test file was found. In a terminal, run: node jugnu/build-test.js');
      post('prepared', { form: form, langs: langs, tests: tests });
      return langs;
    });
  }

  /**
   * What the runner is told. The switches are the ones the real child's page reads from the test file for a coach's
   * test (one item at a time, Next only, and so on), so the screens behave as they do there. Left out on purpose:
   * the two warm-ups (to keep the demo short) and every rule that listens to the recorder (the demo has none).
   */
  function runnerOptions(battery, onEvent) {
    var ui = battery.ui || {};
    return {
      battery: battery,
      now: function () { return performance.now(); },
      session_id: 'demo-' + Date.now(),
      onEvent: onEvent,
      audio_check: true,
      warmup: false,
      keypad_warmup: false,
      oral_practice: false,
      one_at_a_time: ui.one_at_a_time === true,
      cell_pace: ui.cell_pace === true,
      cell_next_only: ui.cell_next_only === true,
      comp_all_questions: ui.comp_all_questions === true,
      section_recording: ui.section_recording === true,
      skip_last_word: ui.auto_no_last_word === true,
      ceiling: ui.r28_ceiling === true,
      story_clock: ui.r28_story_clock === true,
    };
  }

  /** The numbers of each finished task, as the coach's results page needs them. Never the answers themselves. */
  function resultsOf(r) {
    return r.runner.results().map(function (x) {
      return {
        task_id: x.task_id, role: r.roles[x.task_id] || 'other', mode: x.mode, scored_on: x.scored_on,
        attempted: x.attempted, correct: x.correct, incorrect: x.incorrect, per_minute: x.per_minute,
        stop_reason: x.stop_reason, time_used_ms: x.time_used_ms,
        reached: Array.isArray(x.cells) ? x.cells.filter(function (c) { return c.how === 'tap' || c.how === 'auto'; }).length : null,
      };
    });
  }

  function tell(r, v) {
    var t = v.task || null;
    post('state', {
      phase: root.getAttribute('data-phase') || v.phase,
      task_id: t ? t.id : null,
      role: t ? (r.roles[t.id] || 'other') : null,
      mode: t ? t.mode : null,
      first: !!t && v.task_index === 0,
      task_index: v.task_index,
      tasks: v.tasks,
      item_index: v.item_index != null ? v.item_index : null,
      items_n: v.items_n != null ? v.items_n : null,
      cell_index: v.cell_index != null ? v.cell_index : null,
      cells_n: v.cells_n != null ? v.cells_n : null,
      time_limit_s: t && t.time_limit_s ? t.time_limit_s : null,
      coach_menu: menuOpen,
      lang: r.lang,
    });
  }

  function handback(r) {
    r.runner.log('handover_out');
    post('handback', { results: resultsOf(r), lang: r.lang });
  }

  function clear() {
    token += 1;
    menuOpen = false;
    if (run) {
      try { run.voice.stop(); } catch (_) { /* nothing playing */ }
      try { run.view.destroy(); } catch (_) { /* already gone */ }
    }
    run = null;
    window.__sae = null;
    // the screens leave their own classes and attributes on the mount: a new test starts from a bare one
    root.className = '';
    ['lang', 'dir', 'data-phase', 'data-mode', 'data-task-mode'].forEach(function (a) { root.removeAttribute(a); });
  }

  function start(o) {
    clear();
    var mine = token;
    var lang = o && o.lang === 'ur' ? 'ur' : 'en';
    var name = o && typeof o.name === 'string' ? o.name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) : '';
    say('Getting the test ready…');
    return load(lang).then(function (file) {
      if (mine !== token) return;
      var cut = pick.pickDemo(file, { lang: lang, core: SAE.core });
      if (!cut.order.length) throw new Error('This test file has no task the demo can run.');
      var battery = cut.battery;
      var ui = battery.ui || {};
      var r = { lang: lang, roles: cut.roles, events: [], runner: null, view: null, voice: null };
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr';
      say('');

      r.runner = SAE.core.createRunner(runnerOptions(battery, function (e) { r.events.push(e); }));
      // base: clips are named from the folder that holds sa/ (one up from the page's base). unlock: Jugnu's own
      // audio elements, opened by the visitor's taps, so a line that starts by itself is not refused by the browser.
      r.voice = SAE.voice.create({ lang: lang, base: '../', muted: muted, unlock: ui.r10_bigger_audio === true || ui.r10_practice_gap === true });
      r.view = SAE.ui.mount(root, {
        runner: r.runner, battery: battery, lang: lang, mode: 'proctored', speak: r.voice.speak,
        preload: typeof r.voice.preload === 'function' ? r.voice.preload : null,
        check_words: battery.check_words || null,
        child: name ? { first_name: name } : null,
        art_base: '../wq/',
        // No level meter: given as null, the screens do not go looking for one of their own.
        micLevel: null,
        micProbe: null,
        onState: function (v) { tell(r, v); },
        // Where a real test starts and stops the recorder. Here: a word to the demo page, nothing else.
        onRecordStart: function (t) { r.events.push({ type: 'demo_record_start', task_id: t.id }); post('recording', { on: true, task_id: t.id }); },
        onRecordStop: function (t) { r.events.push({ type: 'demo_record_stop', task_id: t.id }); post('recording', { on: false, task_id: t.id }); },
        onCoachMenu: function (open) { menuOpen = !!open; },
        onHandover: function () { r.runner.log('handover_in'); },
        // The coach's 3-second hold on the hand-back screen.
        onUnlock: function () { handback(r); },
        passage_punct: ui.passage_punct === true,
        section_recording: ui.section_recording === true,
        auto_child_last_word: ui.auto_child_last_word === true,
        ur_fit: ui.ur_fit === true,
        r28: { letter_pick: ui.r28_letter_pick === true, mcq: ui.r28_mcq === true, ceiling: ui.r28_ceiling === true },
      });
      // the small dot in the corner: in the demo nothing is sent, so it never turns green
      r.view.setSync({ state: 'local' });
      run = r;
      window.__sae = { runner: r.runner, ui: r.view, voice: r.voice, events: r.events, picked: cut.picked };
    }).catch(function (e) {
      if (mine !== token) return;
      clear();
      say((e && e.message) || 'The test could not be started.');
      post('error', { message: (e && e.message) || 'The test could not be started.' });
    });
  }

  function quiet(r) { try { r.voice.stop(); } catch (_) { /* nothing playing */ } }

  /** Through a task's explanation and practice to its Ready screen. Practice is never scored, so nothing is lost. */
  function toReady(runner) {
    var v = runner.view();
    if (v.phase === 'instruction') { runner.instructionDone(); v = runner.view(); }
    for (var guard = 0; v.phase === 'practice' && v.practice && guard < 20; guard += 1) {
      if (!runner.practiceModelled()) runner.practiceAnswer(typeof v.practice.target_index === 'number' ? v.practice.target_index : v.practice.target);
      v = runner.view();
    }
  }

  function advance() {
    var r = run;
    if (!r) return;
    quiet(r);
    if (root.getAttribute('data-phase') === 'handover') {
      // the same button a person taps
      var go = root.querySelector('.sae-handover .sae-primary');
      if (go) go.click();
      return;
    }
    var v = r.runner.view();
    if (v.phase === 'battery_intro') { r.runner.start(); v = r.runner.view(); }
    if (v.phase === 'audio_check') r.runner.audioCheck(true);
    else if (v.phase === 'warmup') r.runner.warmupDone(0, 1);
    else if (v.phase === 'keypad_warmup') r.runner.keypadWarmupDone(0);
    else if (v.phase === 'oral_practice') r.runner.oralPracticeDone(false);
    else if (v.phase === 'instruction' || v.phase === 'practice') toReady(r.runner);
    else if (v.phase === 'task_end') r.runner.next();
    r.view.render();
  }

  /** The coach's "End this task" (the task is kept as ended by the coach), then the next task or the end. */
  function endTask() {
    var r = run;
    if (!r) return;
    quiet(r);
    var v = r.runner.view();
    if (v.phase === 'keypad_warmup') r.runner.keypadWarmupDone(0);
    if (v.phase === 'oral_practice') r.runner.oralPracticeDone(false);
    r.runner.coachEnd();
    if (r.runner.view().phase === 'task_end') r.runner.next();
    r.view.render();
  }

  /** Presses the coach's corner. The screens' own 3-second timer does the rest, as for a finger. */
  function hold() {
    var zone = root.querySelector('.sae-hold');
    if (!zone || typeof window.PointerEvent !== 'function') {
      // no corner on this screen, or a browser without pointer events: on the hand-back screen, go straight on
      if (run && run.runner.view().phase === 'battery_end') handback(run);
      return;
    }
    zone.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true, pointerType: 'mouse' }));
  }

  function onCommand(d) {
    switch (d.cmd) {
      case 'start': start(d); break;
      case 'advance': advance(); break;
      case 'end_task': endTask(); break;
      case 'hold': hold(); break;
      case 'unlock': if (run) { quiet(run); handback(run); } break;
      case 'mute':
        muted = !!d.on;
        if (run) run.voice.setMuted(muted);
        break;
      case 'restart': clear(); say(''); post('stopped'); break;
      case 'hello': announce(); break;
      default: break;
    }
  }

  window.addEventListener('message', function (e) {
    // only the demo page that holds this frame, and only from this site
    if (!page || e.source !== page || e.origin !== location.origin) return;
    var d = e.data;
    if (!d || d.type !== 'jugnu-demo:cmd' || typeof d.cmd !== 'string') return;
    onCommand(d);
  });

  // As on the real page: a line held while the page was hidden plays on when it is shown again.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'hidden' && run) run.voice.resume();
  });

  /** Reads the test files (once) and tells the demo page what they hold, or that they could not be read. */
  function announce() {
    return prepare().catch(function (e) {
      say((e && e.message) || 'The test could not be read.');
      post('error', { message: (e && e.message) || 'The test could not be read.' });
    });
  }

  if (page) {
    announce();
  } else {
    // opened on its own: run at once
    muted = q.get('muted') === '1';
    start({ lang: q.get('lang') === 'ur' ? 'ur' : 'en', name: q.get('name') || 'Sara' });
  }
}());
