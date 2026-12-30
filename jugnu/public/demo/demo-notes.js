/**
 * The words beside the demo's phone: the eight steps of the rail and, for each thing a visitor can see, one note with
 * two short parts, "What is happening" and "How it works". A third line, shown under the label "In this demo", says
 * where the demo differs from a real test.
 *
 * The notes are written for a teacher trainer or a programme manager, in short plain sentences. Every "How it works"
 * line states something the code does; the file that proves each one is listed in this folder's README.md. A note that quotes a number (items, seconds, the early-stop rule) reads it from the task that was
 * picked (demo-pick.js), so the words stay true when the starter test is replaced by another one.
 *
 *   stepOf(state)        → 1..8, the step of the rail the page is on
 *   noteFor(state, ctx)  → { id, step, title, what, how, demo } as plain strings
 *   example(read)        → an example of AI marks for the read-aloud task (shown on the results screen, labelled)
 *   stopWords(reason)    → how a task ended, in the words of the coach's results page
 *   state: { view: 'start' | 'stage' | 'results', phase, role: 'read' | 'tap' | 'type' | 'other', first, coach_menu }
 *          phase is the screen the engine shows (handover, battery_intro, audio_check, instruction, practice, ready,
 *          running, task_end, battery_end …); first is true while the test's first task is on.
 *   ctx:   { picked: { read, tap, type } } from pickDemo(); gated: true when the test file makes Next wait for Jugnu
 *
 * Plain JavaScript with no dependencies: window.JugnuDemo.notes in the browser, module.exports under Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.JugnuDemo = root.JugnuDemo || {}; root.JugnuDemo.notes = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var STEPS = Object.freeze([
    { n: 1, label: 'The coach starts a test' },
    { n: 2, label: 'Hand over the phone' },
    { n: 3, label: 'Jugnu says hello and checks the sound' },
    { n: 4, label: 'Practice first' },
    { n: 5, label: 'The child reads aloud' },
    { n: 6, label: 'Tap and type' },
    { n: 7, label: 'Hand back' },
    { n: 8, label: 'Results' },
  ]);

  /** Shown on the phone's frame while a real test would be recording. */
  var STAND_IN = 'In a real test the phone is recording now. In this demo the microphone stays off.';

  var PRIVACY = 'The microphone is never opened in this demo. The demo does not save or send anything you do. The website it is on may count visits and clicks.';

  /** How far to trust AI marks: the facts of the published check, and no others. */
  var CAVEAT = Object.freeze([
    'AI marks are estimates.',
    'An earlier version of this marking was checked against trained human graders, on recordings of children in schools.',
    'On most tasks it agreed with a grader 1 to 4 percentage points less often than a second grader did.',
    'That is close enough for the average of a large group.',
    'It is not close enough to judge one child: one child\'s story-reading score could be 18 words a minute away from a grader\'s.',
    'The marking in this release is newer and has not yet been checked the same way.',
    'The starter test has not been piloted.',
  ]);

  var END = Object.freeze({
    run: Object.freeze({
      title: 'Run it yourself',
      text: 'Jugnu runs on your own computer. Get the code, then start it with one command:',
      command: 'node jugnu/server.js',
      after: 'It needs Node.js 22 or newer and nothing else. Tests and recordings stay on your computer, unless you turn on AI marking.',
      link: 'https://github.com/Orenda-Project/rumi-platform/tree/main/jugnu',
      link_text: 'Get the code',
    }),
    items: Object.freeze({
      title: 'Add your own items',
      text: 'The starter test is there so you can try the tool. For real use, put in letters, words, stories and sums that fit your curriculum and language, and try them out first. The guide is the file jugnu/docs/ADD_YOUR_OWN_ITEMS.md in the code.',
    }),
  });

  function picked(ctx, role) { return (ctx && ctx.picked && ctx.picked[role]) || null; }
  function join(parts) { return parts.filter(Boolean).join(' '); }

  /** "5 of the task's 10 items", or nothing when the task was not cut. */
  function cutItems(p) {
    if (!p || !p.items || !p.full_items || p.full_items <= p.items) return '';
    return p.items + ' of the task\'s ' + p.full_items + ' items';
  }
  /** True when the demo shortened the task's clock. */
  function cutClock(p) { return !!(p && p.clock_s && p.full_clock_s && p.full_clock_s > p.clock_s); }

  /** The early-stop rule of the task that was picked, in words; nothing when it has none. */
  function stopRule(p) {
    var s = (p && p.stop) || {};
    if (s.consecutive_errors) return 'After ' + s.consecutive_errors + ' wrong answers in a row the task ends early, the same rule human testers use.';
    if (s.first_line_n && s.first_line_min_correct > 1) return 'If fewer than ' + s.first_line_min_correct + ' of the first ' + s.first_line_n + ' answers are right, the task ends early, the same rule human testers use.';
    if (s.first_line_n) return 'If the first ' + s.first_line_n + ' answers are all wrong, the task ends early, the same rule human testers use.';
    return '';
  }

  /** The kinds of task this demo runs, as a short list. */
  function kinds(ctx) {
    var list = [];
    if (picked(ctx, 'read')) list.push('one read-aloud task');
    if (picked(ctx, 'tap')) list.push('one tap task');
    if (picked(ctx, 'type')) list.push('one typing task');
    if (!list.length) return 'the first tasks of the test, cut short';
    if (list.length === 1) return list[0];
    return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
  }

  var NOTES = [
    {
      id: 'start', step: 1,
      what: 'A coach opens Jugnu and chooses the child\'s grade, the language Jugnu speaks and the part of the test. One tap on Start begins.',
      how: 'This is a copy of the coach\'s real start page. The real page keeps each test on the coach\'s own computer. Before the first test it also checks the microphone once.',
      demo: function (ctx) {
        return 'Here the grade and the part are only for show. Whatever you choose, you get the same short test: ' + kinds(ctx) + '. Only the language changes what you hear.';
      },
    },
    {
      id: 'handover', step: 2,
      what: 'The phone shows the child\'s name, and the coach hands the phone over. A tap on Start begins the child\'s part.',
      how: 'From here the screen belongs to the child. The coach\'s controls are out of sight: only a 3-second press on the top-left corner brings them back. A real test also fills the whole screen, keeps it awake and blocks the Back button.',
      demo: 'Your tap on Start also lets your browser play Jugnu\'s voice. The demo does not fill your screen.',
    },
    {
      id: 'hello', step: 3,
      what: 'Jugnu, a firefly, greets the child out loud. The child taps Start when ready.',
      how: 'Jugnu speaks every instruction, so a child who cannot read yet can still take the test. Each line is a recorded clip. If a clip is missing, the phone\'s own voice reads the line when it has one for that language.',
    },
    {
      id: 'sound', step: 3,
      what: 'Jugnu says the name of one of two pictures. The child taps the picture they heard.',
      how: 'This is the sound check, and it must be passed before the test starts. A wrong tap, or a tap on "I can\'t hear", brings up a "check your headphones" screen. Then the child tries again.',
      demo: 'A real test goes on with a short tapping warm-up, popping bubbles. The demo leaves that out to save time.',
    },
    {
      id: 'instruction', step: 4,
      what: function (ctx) {
        return join([
          'Jugnu explains the first task out loud. The same words are on the screen, with a button to hear them again.',
          ctx && ctx.gated ? 'Next stays pale until Jugnu has finished speaking.' : '',
        ]);
      },
      how: 'Every task starts the same way: Jugnu explains it, the child practises, then the real items begin. What Jugnu says, the clock and the rules of each task all come from one test file. A team can change that file without changing the program.',
    },
    {
      id: 'practice', step: 4,
      what: function (ctx, state) {
        var p = picked(ctx, 'read');
        if ((!state || state.role === 'read' || !state.role) && p && p.practice_modelled) {
          return 'First a practice item. Jugnu shows it and says the answer aloud, so the child knows what to do. Then the child taps Next.';
        }
        return 'First a practice item. The child answers it, and Jugnu says if it was right.';
      },
      how: 'Practice is never scored. It is the only time Jugnu gives an answer away: after this the child gets no feedback and never sees a mark. In a tap or typing task Jugnu says if the practice answer was right. A wrong one gets one more try, then Jugnu shows the right one.',
    },
    {
      id: 'ready', step: 5,
      what: 'Jugnu says it is the child\'s turn. The task starts when the child taps Go.',
      how: function (ctx) {
        var p = picked(ctx, 'read');
        if (p && p.full_clock_s) {
          return 'The clock starts with that tap, not before, so listening to the instructions never uses up the child\'s time. In a real test this task has a ' + p.full_clock_s + '-second clock.';
        }
        return 'Nothing counts before that tap, so listening to the instructions never works against the child.';
      },
      demo: function (ctx) {
        var p = picked(ctx, 'read');
        return cutClock(p) ? 'The clock here is ' + p.clock_s + ' seconds.' : '';
      },
    },
    {
      id: 'read', step: 5,
      what: function (ctx) {
        var p = picked(ctx, 'read');
        var clock = p && p.clock_s ? 'The bar at the top shows the time running out.' : '';
        if (p && p.one_at_a_time) return join(['One item shows at a time. The child says it aloud, then taps Next.', clock]);
        return join(['The child reads the items on the screen aloud.', clock]);
      },
      how: 'In a real test the phone records the child\'s voice during this task. The recording is saved on the phone in one-second pieces and sent when there is a connection, so a dropped network does not lose it. Nothing is marked on the spot, and the child sees no score.',
      demo: function (ctx) {
        var p = picked(ctx, 'read');
        var parts = ['The microphone stays off.'];
        if (cutClock(p)) parts.push('The clock is ' + p.clock_s + ' seconds, not ' + p.full_clock_s + '.');
        if (cutItems(p)) parts.push('You get ' + cutItems(p) + '.');
        return join(parts);
      },
    },
    {
      id: 'read_end', step: 5,
      what: 'The task is over: the clock ran out, the child reached the last item, or the coach ended it. Jugnu says well done and moves on.',
      how: 'The child gets the same friendly ending however the task went, and no score. In a real test the recording stops here. It waits on the phone until it has been sent.',
    },
    {
      id: 'tap', step: 6,
      what: 'Now a task the child answers by tapping. As before, Jugnu explains it and there is practice first.',
      how: function (ctx) {
        return join([
          'The phone marks each tap at once by a fixed rule: the answer tapped is the right one, or it is not. No AI is used. After the practice, the child is not told which answers were right.',
          stopRule(picked(ctx, 'tap')),
        ]);
      },
      demo: function (ctx) {
        var p = picked(ctx, 'tap');
        return cutItems(p) ? 'The demo has ' + cutItems(p) + '.' : '';
      },
    },
    {
      id: 'type', step: 6,
      what: function (ctx) {
        var p = picked(ctx, 'type');
        if (p && p.mode === 'keyboard') return 'Now a task the child answers by typing. Jugnu says a word, and the child types it on a letter keyboard.';
        return 'Now a task the child answers by typing. The question is on the screen, and the child types a number on the number pad.';
      },
      how: function (ctx) {
        var p = picked(ctx, 'type');
        return join([
          'Typed answers are marked on the phone too: what the child typed is the right answer, or it is not.',
          p && p.full_clock_s ? 'Because this task has a clock, the phone also works out how many right answers that makes per minute.' : '',
          stopRule(p),
        ]);
      },
      demo: function (ctx) {
        var p = picked(ctx, 'type');
        return join([
          cutItems(p) ? 'The demo has ' + cutItems(p) + '.' : '',
          cutClock(p) ? 'Its clock is ' + p.clock_s + ' seconds, not ' + p.full_clock_s + '.' : '',
          p && p.mode === 'keypad' ? 'A real test also lets the child try the number pad before the first typing task.' : '',
        ]);
      },
    },
    {
      id: 'coach_menu', step: null,
      what: 'This is the coach\'s menu. It opened because the top-left corner was held for 3 seconds.',
      how: 'The coach can end the task on the screen, or carry on. A task ended here is kept as "ended by the coach", so nobody mistakes it for a child who could not answer.',
    },
    {
      id: 'handback', step: 7,
      what: 'The test is over, and Jugnu asks the child to give the phone back. The screen stays like this until the coach takes over.',
      how: 'The coach presses and holds the top-left corner for 3 seconds. A quick tap does nothing, so a child cannot leave the test by accident. During a test the same hold opens a small menu where the coach can end a task.',
      demo: 'Try it: press and hold the top-left corner of the phone, where the ring is. Or use the button "Hold the corner for me".',
    },
    {
      id: 'results', step: 8,
      what: function (ctx) {
        var real = picked(ctx, 'tap') || picked(ctx, 'type');
        var read = picked(ctx, 'read');
        return join([
          'The coach sees the results, task by task.',
          real ? 'The tap and typing tasks show your real counts from this demo.' : '',
          read ? 'The read-aloud task shows an example, because the demo recorded nothing.' : '',
        ]);
      },
      how: 'Tap and typed answers were marked on the phone by fixed rules. In a real test each read-aloud recording is turned into a small audio file. It goes to an AI model with the list of items the child was asked to read. The model sends back a mark for each item: right, wrong or not reached. This AI marking can be left off: the coach can still listen to every recording.',
      demo: 'AI marks are estimates. The card under the tasks says how far to trust them.',
    },
    {
      // a screen the notes do not know by name (a kind of task the demo does not usually show)
      id: 'other', step: 6,
      what: 'The test goes on. Jugnu explains each task, the child answers, and the next task follows.',
      how: 'Every screen in this phone is drawn by the same program that runs a real test. Only the recording and the sending are left out of the demo.',
    },
  ];

  /**
   * An EXAMPLE of what AI marking sends back for a read-aloud task: one mark for each item the child was shown, and
   * the numbers worked out from the marks. The pattern is fixed, the same for every visitor whatever they did, so it
   * cannot be taken for anyone's score. read: the picked read-aloud task (pickDemo().picked.read).
   */
  function example(read) {
    var cells = (read && Array.isArray(read.cells) && read.cells) || [];
    var tried = cells.length ? Math.min(cells.length, Math.max(1, Math.round(cells.length * 0.8))) : 0;
    var marks = cells.map(function (show, i) {
      return { show: show, mark: i >= tried ? 'not_reached' : (i % 5 === 3 ? 'wrong' : 'right') };
    });
    var correct = marks.filter(function (m) { return m.mark === 'right'; }).length;
    var seconds = read && read.clock_s ? read.clock_s : null;
    return { cells: marks, attempted: tried, correct: correct, per_minute: seconds ? Math.round((correct * 60) / seconds) : null };
  }

  /** How a task ended, in the words of the coach's results page. The runner's own names come in. */
  var STOPS = Object.freeze({
    time_up: 'The time ran out.',
    early_stop_first_line: 'Stopped early: the first items were all missed, so Jugnu moved on.',
    consecutive_errors: 'Stopped early after several misses in a row.',
    coach_end: 'Ended by the coach. In this demo, "Skip this step" ends a task the same way.',
  });
  function stopWords(reason) {
    if (!reason) return '';
    if (STOPS[reason]) return STOPS[reason];
    return /^skipped/.test(String(reason)) ? 'Skipped.' : '';
  }

  var BY_ID = {};
  NOTES.forEach(function (n) { BY_ID[n.id] = n; });

  var BEFORE_GO = { instruction: true, practice: true, listen: true, keypad_warmup: true, oral_practice: true, mic_check: true };

  /** The note for a state of the page, before the coach's menu is considered. */
  function baseOf(state) {
    var s = state || {};
    if (s.view === 'start' || !s.view) return BY_ID.start;
    if (s.view === 'results') return BY_ID.results;
    switch (s.phase) {
      case 'handover': return BY_ID.handover;
      case 'battery_intro': return BY_ID.hello;
      case 'audio_check': case 'warmup': return BY_ID.sound;
      case 'battery_end': return BY_ID.handback;
      default: break;
    }
    // The first task's explanation and practice are the "practice first" step, whatever kind of task it is.
    if (s.first && BEFORE_GO[s.phase]) return s.phase === 'practice' ? BY_ID.practice : BY_ID.instruction;
    if (s.role === 'read') {
      if (s.phase === 'ready') return BY_ID.ready;
      if (s.phase === 'task_end') return BY_ID.read_end;
      return BEFORE_GO[s.phase] ? BY_ID.instruction : BY_ID.read;
    }
    if (s.role === 'tap') return BY_ID.tap;
    if (s.role === 'type') return BY_ID.type;
    return BY_ID.other;
  }

  function stepOf(state) {
    var n = baseOf(state);
    // a read-aloud task that is not the first one: its explanation belongs to the reading step
    if (n === BY_ID.instruction && state && !state.first) return 5;
    return n.step;
  }

  function str(x, ctx, state) { return String(typeof x === 'function' ? x(ctx || {}, state || null) : (x || '')).replace(/\s+/g, ' ').trim(); }

  /** A note's three lines as plain strings. */
  function textOf(note, ctx, state) {
    return { what: str(note.what, ctx, state), how: str(note.how, ctx, state), demo: str(note.demo, ctx, state) };
  }

  function noteFor(state, ctx) {
    var step = stepOf(state);
    var note = state && state.view === 'stage' && state.coach_menu ? BY_ID.coach_menu : baseOf(state);
    var t = textOf(note, ctx, state);
    return { id: note.id, step: step, title: STEPS[step - 1].label, what: t.what, how: t.how, demo: t.demo };
  }

  return { STEPS: STEPS, NOTES: NOTES, STAND_IN: STAND_IN, PRIVACY: PRIVACY, CAVEAT: CAVEAT, END: END, stepOf: stepOf, noteFor: noteFor, textOf: textOf, example: example, stopWords: stopWords };
}));
