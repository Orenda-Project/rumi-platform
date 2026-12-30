/**
 * The demo page: a phone frame that runs a real Jugnu test, and beside it one note for the step the visitor is on.
 *
 * The phone frame holds two pages of this folder, one shown at a time:
 *   coach.html   the coach's screens (start a test, results): copies of the real pages, filled from this page
 *   stage.html   the child's screens: the real test, run with no recorder, no store and no upload
 * This page only listens to them and tells them what to show (the messages are listed in stage.js and coach-view.js).
 * It keeps nothing: the step, the language and the results live in memory until the tab is closed.
 *
 * Steps 1 and 8 are the coach's screens, steps 2 to 7 are the stage. The step and the note follow what the stage
 * says is on its screen (demo-notes.js), so they cannot run ahead of the phone or fall behind it.
 *
 *   index.html?form=<test id>   run another test file from ../sa/batteries (default: the starter test)
 */
(function () {
  'use strict';

  var notes = window.JugnuDemo.notes;
  var $ = function (id) { return document.getElementById(id); };
  var q = new URLSearchParams(location.search);
  var FORM_RX = /^sa\.coach\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?$/;
  var form = FORM_RX.test(q.get('form') || '') ? q.get('form') : null;
  var CHILD = 'Sara';
  var HOLD_MS = 3000; // the coach's press-and-hold, as long as the screens ask for
  // The height at which the test's answer screens fit without scrolling inside the phone, measured on the starter
  // test at a phone's width (Urdu's tall script needs more). When the frame on this page is shorter, the child's
  // screen is drawn at this height, no wider than a phone, and scaled down to fit: a picture of a taller phone.
  var FIT_HEIGHT = { en: 576, ur: 780 };
  var FIT_WIDTH = 400;
  var MIN_SCALE = 0.7;

  var coach = $('coach');
  var stage = $('stage');
  var S = {
    view: 'start',     // start | stage | results
    lang: 'en',
    grade: null,       // the grade tapped on the start screen (for show: it only comes back on the results screen)
    prepared: null,    // { langs, tests } once the stage has read the test files
    coachReady: false,
    stage: null,       // the last thing the stage said is on its screen
    recording: false,  // a real test would be recording now
    muted: false,
    holding: false,
    error: null,
    lastNote: null,
  };

  if (form) stage.src = 'stage.html?form=' + encodeURIComponent(form);

  function send(frame, msg) { if (frame.contentWindow) frame.contentWindow.postMessage(msg, location.origin); }
  function command(cmd, more) {
    var msg = { type: 'jugnu-demo:cmd', cmd: cmd };
    for (var k in more || {}) if (Object.prototype.hasOwnProperty.call(more, k)) msg[k] = more[k];
    send(stage, msg);
  }

  /** What the notes need to know about the test in the language chosen. */
  function ctx() {
    var t = S.prepared && S.prepared.tests ? S.prepared.tests[S.lang] : null;
    return { picked: t ? t.picked : { read: null, tap: null, type: null }, gated: !!(t && t.gated) };
  }

  /** Where the page is, in the words demo-notes.js understands. */
  function where() {
    if (S.view !== 'stage') return { view: S.view };
    var s = S.stage || { phase: 'handover' };
    return { view: 'stage', phase: s.phase, role: s.role, first: !!s.first, coach_menu: !!s.coach_menu };
  }

  // ---------- drawing ----------

  function drawRail(step) {
    var host = $('rail');
    if (!host.firstChild) {
      notes.STEPS.forEach(function (st) {
        var li = document.createElement('li');
        var n = document.createElement('span');
        n.className = 'n';
        n.textContent = String(st.n);
        n.setAttribute('aria-hidden', 'true');
        // read out as "Step 1: The coach starts a test"; on a wide screen the number is drawn beside the label
        var label = document.createElement('span');
        label.className = 'label';
        var said = document.createElement('span');
        said.className = 'vh';
        said.textContent = 'Step ' + st.n + ': ';
        label.appendChild(said);
        label.appendChild(document.createTextNode(st.label));
        li.appendChild(n);
        li.appendChild(label);
        host.appendChild(li);
      });
    }
    var picked = ctx().picked;
    [].forEach.call(host.children, function (li, i) {
      var n = i + 1;
      li.className = n === step ? 'is-now' : n < step ? 'is-done' : '';
      // a test with no read-aloud task has nothing to show on step 5
      if (n === 5 && S.prepared && !picked.read && n !== step) li.className += ' is-off';
      if (n === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
  }

  function drawWho(step) {
    var who = $('who');
    var words = step === 1 || step === 8 ? 'The coach\'s screen'
      : step === 2 ? 'The coach\'s screen, about to hand the phone over'
        : step === 7 ? 'The child\'s screen, waiting for the coach'
          : 'The child\'s screen';
    var rec = S.view === 'stage' && S.recording;
    if (rec) words = notes.STAND_IN;
    who.className = 'who' + (rec ? ' is-rec' : (step >= 3 && step <= 7 ? ' is-child' : ''));
    if ($('who-words').textContent !== words) $('who-words').textContent = words;
  }

  function nextLabel(step) {
    if (S.error) return 'Try again';
    if (step === 1) return 'Start the test';
    if (step === 7) return S.holding ? 'Holding the corner…' : 'Hold the corner for me';
    if (step === 8) return 'Start again';
    return 'Skip this step';
  }

  function draw() {
    var at = where();
    var note = notes.noteFor(at, ctx());
    var step = note.step;
    drawRail(step);
    drawWho(step);

    var key = note.id + '|' + step + '|' + S.lang + '|' + (S.error || '') + '|' + (S.prepared ? 1 : 0);
    if (key !== S.lastNote) {
      S.lastNote = key;
      $('note-step').textContent = 'Step ' + step + ' of ' + notes.STEPS.length;
      $('note-title').textContent = note.title;
      // read out with the note, for a visitor who cannot see the heading change
      $('note-said').textContent = 'Step ' + step + ' of ' + notes.STEPS.length + ': ' + note.title + '.';
      if (S.error) {
        $('note-what').textContent = S.error;
        $('note-how').textContent = 'The demo reads a test file from the folder beside it. If you are running Jugnu yourself, build the test first: node jugnu/build-test.js';
        $('note-demo').hidden = true;
      } else if (!S.prepared) {
        $('note-what').textContent = 'Getting the demo ready…';
        $('note-how').textContent = 'The phone on this page runs the screens of a real test, in your browser.';
        $('note-demo').hidden = true;
      } else {
        $('note-what').textContent = note.what;
        $('note-how').textContent = note.how;
        $('note-demo').hidden = !note.demo;
        $('note-demo-words').textContent = note.demo;
      }
      // a short fade tells the eye the note changed (not when the visitor asked for less motion: demo.css)
      var card = $('note');
      card.classList.remove('is-new');
      void card.offsetWidth;
      card.classList.add('is-new');
    }

    var next = $('next');
    next.textContent = nextLabel(step);
    next.disabled = (!S.prepared && !S.error) || S.holding;
    next.className = 'btn' + (step >= 2 && step <= 6 ? ' is-quiet' : '');

    $('corner').hidden = !(S.view === 'stage' && step === 7);
    $('end').hidden = step !== 8;
    document.body.setAttribute('data-step', String(step));
    document.body.setAttribute('data-note', note.id);
  }

  /** Sizes the child's screen: full size when the frame is tall enough, else drawn taller and scaled down to fit. */
  function fit() {
    var frame = $('screen');
    var box = $('stage-box');
    var want = FIT_HEIGHT[S.lang] || FIT_HEIGHT.en;
    var scale = Math.max(MIN_SCALE, Math.min(1, frame.clientHeight / want));
    if (scale >= 0.995) {
      box.style.setProperty('--s', '1');
      box.style.setProperty('--w', '100%');
      return;
    }
    scale = Math.round(scale * 1000) / 1000;
    box.style.setProperty('--s', String(scale));
    box.style.setProperty('--w', Math.round(Math.min(frame.clientWidth / scale, FIT_WIDTH)) + 'px');
  }

  function showFrame(which) {
    coach.hidden = which !== 'coach';
    $('stage-box').hidden = which !== 'stage';
    fit();
  }

  function coachStart() {
    if (!S.coachReady) return;
    if (S.error) { send(coach, { type: 'jugnu-demo:coach', view: 'fail', message: S.error }); return; }
    if (!S.prepared) return;
    send(coach, { type: 'jugnu-demo:coach', view: 'start', langs: S.prepared.langs, tests: S.prepared.tests, lang: S.lang });
  }

  // ---------- what the visitor can do ----------

  function begin(lang, fromFrame) {
    if (!S.prepared || S.view === 'stage') return;
    if (lang && S.prepared.langs.indexOf(lang) >= 0) S.lang = lang;
    S.view = 'stage';
    S.stage = { phase: 'handover' };
    S.recording = false;
    // the stage is shown first, at its final size, so the screens measure a frame that is really there
    showFrame('stage');
    command('mute', { on: S.muted });
    command('start', { lang: S.lang, name: CHILD });
    // the tap came from inside the phone: keep the keyboard there
    if (fromFrame) stage.focus();
    draw();
  }

  function again() {
    command('restart');
    S.view = 'start';
    S.stage = null;
    S.recording = false;
    S.holding = false;
    showFrame('coach');
    coachStart();
    draw();
  }

  /** The results screen: real counts for what the phone marked, an example for the read-aloud task. */
  function results(list) {
    var t = S.prepared.tests[S.lang];
    var picked = t.picked;
    var title = function (id, role) {
      var p = picked[role];
      return (p && p.id === id && p.title && (p.title.en || p.title.ur)) || id;
    };
    var tasks = (list || []).map(function (r) {
      if (r.role === 'read') return { kind: 'example', id: r.task_id, title: title(r.task_id, 'read'), read: picked.read };
      if (r.scored_on === 'phone') {
        return { kind: 'marked', id: r.task_id, title: title(r.task_id, r.role), attempted: r.attempted, correct: r.correct, per_minute: r.per_minute, stop_reason: r.stop_reason };
      }
      return { kind: 'other', id: r.task_id, title: r.task_id };
    });
    S.view = 'results';
    S.recording = false;
    S.holding = false;
    var inPhone = document.activeElement === stage;
    showFrame('coach');
    send(coach, { type: 'jugnu-demo:coach', view: 'results', child: { first_name: CHILD, grade: S.grade || (t.grades && t.grades[0]) || null }, lang: S.lang, tasks: tasks });
    // Jugnu stops talking and the stage is cleared: its numbers are on the results screen now
    command('restart');
    if (inPhone) coach.focus();
    draw();
  }

  function next() {
    if (S.error) { location.reload(); return; }
    var step = notes.stepOf(where());
    if (step === 1) { begin(S.lang, false); return; }
    if (step === 8) { again(); return; }
    if (step === 7) {
      // the coach's own hold, done for the visitor: the ring on the phone's corner fills for 3 seconds
      S.holding = true;
      command('hold');
      setTimeout(function () { if (S.holding) { S.holding = false; if (S.view === 'stage') command('unlock'); draw(); } }, HOLD_MS + 1500);
      draw();
      return;
    }
    command(step === 5 || step === 6 ? 'end_task' : 'advance');
  }

  function mute() {
    S.muted = !S.muted;
    var b = $('mute');
    b.setAttribute('aria-pressed', String(S.muted));
    $('mute-words').textContent = S.muted ? 'Sound off' : 'Sound on';
    command('mute', { on: S.muted });
  }

  // ---------- what the two frames say ----------

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d || typeof d.type !== 'string' || d.type.indexOf('jugnu-demo:') !== 0) return;
    var name = d.type.slice('jugnu-demo:'.length);

    if (e.source === coach.contentWindow) {
      if (name === 'coach-ready') { S.coachReady = true; coachStart(); }
      else if (name === 'lang' && S.prepared && S.prepared.langs.indexOf(d.lang) >= 0) { S.lang = d.lang; draw(); }
      else if (name === 'start') { if ([1, 2, 3, 4, 5].indexOf(d.grade) >= 0) S.grade = d.grade; begin(d.lang, true); }
      else if (name === 'again') again();
      return;
    }
    if (e.source !== stage.contentWindow) return;
    if (name === 'prepared') {
      S.prepared = { langs: d.langs || [], tests: d.tests || {} };
      S.error = null;
      if (S.prepared.langs.indexOf(S.lang) < 0) S.lang = S.prepared.langs[0];
      coachStart();
      draw();
    } else if (name === 'state') {
      if (S.view !== 'stage') return;
      S.stage = d;
      draw();
    } else if (name === 'recording') {
      S.recording = !!d.on && S.view === 'stage';
      draw();
    } else if (name === 'handback') {
      if (S.view === 'stage') results(d.results);
    } else if (name === 'error') {
      S.error = d.message || 'The test could not be read.';
      S.view = 'start';
      showFrame('coach');
      coachStart();
      draw();
    }
  });

  function fillEnd() {
    var end = notes.END;
    $('end-run-title').textContent = end.run.title;
    $('end-run-text').textContent = end.run.text;
    $('end-run-command').textContent = end.run.command;
    $('end-run-after').textContent = end.run.after;
    var link = $('end-run-link');
    link.textContent = end.run.link_text;
    link.setAttribute('href', end.run.link);
    $('end-items-title').textContent = end.items.title;
    $('end-items-text').textContent = end.items.text;
    $('privacy-words').textContent = notes.PRIVACY;
  }

  window.addEventListener('resize', fit);
  $('next').addEventListener('click', next);
  $('again').addEventListener('click', again);
  $('mute').addEventListener('click', mute);
  fillEnd();
  showFrame('coach');
  draw();
  // A frame that finished loading before this script ran has already spoken to nobody: ask it again.
  send(coach, { type: 'jugnu-demo:hello' });
  command('hello');
}());
