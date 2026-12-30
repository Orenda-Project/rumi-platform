/**
 * The coach's two screens inside the demo's phone frame: "Start a test" and "Results".
 *
 * They use the markup, the words and the style sheet of the coach's real pages (../coach/). The real pages ask a
 * small server on the coach's computer for what they show. These copies ask nobody: the demo page hands them what to
 * draw, and a tap on Start only tells the demo page which language was chosen.
 *
 * Messages, same site only (the demo page is the parent window):
 *   page → here  { type: 'jugnu-demo:coach', view: 'start', langs, tests, lang }     the start screen
 *                { type: 'jugnu-demo:coach', view: 'results', child, lang, tasks }   the results screen
 *                { type: 'jugnu-demo:coach', view: 'fail', message }                 the test could not be read
 *                { type: 'jugnu-demo:hello' }                                         are you there? (answered: coach-ready)
 *   here → page  { type: 'jugnu-demo:coach-ready' }             this page is loaded
 *                { type: 'jugnu-demo:lang', lang }              another language was chosen
 *                { type: 'jugnu-demo:start', lang, grade }      Start was tapped
 *                { type: 'jugnu-demo:again' }                   "Start another test" was tapped
 *
 * On the results screen the tap and typing tasks show the visitor's real counts. The read-aloud task shows an
 * example (the demo recorded nothing to mark): it sits in a dashed frame with an "Example" tag and is never drawn
 * the way a real score is.
 */
(function () {
  'use strict';

  var notes = window.JugnuDemo.notes;
  var page = window.parent !== window ? window.parent : null;
  var $ = function (id) { return document.getElementById(id); };
  var GRADES = [1, 2, 3, 4, 5];
  var LANG_NAMES = { en: { label: 'English', lang: 'en' }, ur: { label: 'اردو', lang: 'ur' } };
  var MARKS = { right: { sign: '✓', word: 'right' }, wrong: { sign: '✗', word: 'wrong' }, not_reached: { sign: '–', word: 'not reached' } };

  var state = null; // { langs, tests } from the demo page
  var pick = { grade: 3, lang: 'en', block: 'full' };

  function post(name, body) {
    if (!page) return;
    var msg = { type: 'jugnu-demo:' + name };
    for (var k in body || {}) if (Object.prototype.hasOwnProperty.call(body, k)) msg[k] = body[k];
    page.postMessage(msg, location.origin);
  }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  function show(view) {
    $('view-start').hidden = view !== 'start';
    $('view-results').hidden = view !== 'results';
    window.scrollTo(0, 0);
  }

  // ---------- Start a test ----------

  function chips(host, items, current, onPick) {
    host.textContent = '';
    items.forEach(function (it) {
      var b = el('button', { type: 'button', class: 'chip', role: 'radio', 'aria-checked': String(it.value === current) });
      if (it.lang) b.setAttribute('lang', it.lang);
      b.appendChild(el('span', { text: it.label }));
      if (it.sub) b.appendChild(el('small', { text: it.sub }));
      b.addEventListener('click', function () { onPick(it.value); });
      host.appendChild(b);
    });
  }

  function tasksWord(n) { return n === 1 ? '1 task' : n + ' tasks'; }

  /** Draws the form again and keeps the keyboard where it was (a tap on a chip redraws its group). */
  function redraw(groupId, value) {
    drawForm();
    var again = [].slice.call($(groupId).querySelectorAll('.chip'))[value];
    if (again) again.focus();
  }

  function drawForm() {
    var langs = (state && state.langs) || [];
    var test = state && state.tests ? state.tests[pick.lang] || state.tests[langs[0]] : null;
    var go = $('go');
    if (!test) { go.disabled = true; return; }
    if (test.grades.length && test.grades.indexOf(pick.grade) < 0 && !pick.touched) pick.grade = test.grades[0];

    chips($('grades'), GRADES.map(function (g) { return { value: g, label: String(g) }; }), pick.grade, function (g) {
      pick.grade = g; pick.touched = true; redraw('grades', GRADES.indexOf(g));
    });
    chips($('langs'), langs.map(function (l) { return { value: l, label: LANG_NAMES[l].label, lang: LANG_NAMES[l].lang }; }), pick.lang, function (l) {
      pick.lang = l; redraw('langs', langs.indexOf(l)); post('lang', { lang: l });
    });
    var parts = [{ value: 'full', label: 'Whole test', sub: tasksWord(test.tasks) }].concat(test.parts.map(function (b) {
      return { value: b.id, label: b.name, sub: tasksWord(b.tasks) };
    }));
    if (!parts.some(function (p) { return p.value === pick.block; })) pick.block = 'full';
    chips($('blocks'), parts, pick.block, function (b) {
      pick.block = b; redraw('blocks', parts.map(function (p) { return p.value; }).indexOf(b));
    });
    $('block-hint').textContent = pick.block === 'full'
      ? 'The whole test is long for one sitting. Most children do one part at a time.'
      : 'About 5 to 10 minutes.';
    go.disabled = false;
  }

  // ---------- Results ----------

  function when(d) {
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  /** The count and its bar, as the real results page draws them. */
  function scoreLine(box, correct, attempted, perMinute) {
    var line = el('div', { class: 'score' }, [
      el('span', { class: 'score-n', text: String(correct) }),
      el('span', { class: 'score-of', text: 'correct of ' + attempted + ' tried' }),
    ]);
    if (perMinute != null) line.appendChild(el('span', { class: 'score-of', text: '· ' + perMinute + ' a minute' }));
    box.appendChild(line);
    var pct = attempted > 0 ? Math.max(0, Math.min(100, Math.round((correct / attempted) * 100))) : 0;
    var bar = el('div', { class: 'bar', role: 'img', 'aria-label': pct + ' percent correct' }, [el('span')]);
    bar.firstChild.style.width = pct + '%';
    box.appendChild(bar);
  }

  /** A task the phone marked: the visitor's own numbers. */
  function drawMarked(t) {
    var box = el('div', { class: 'task' });
    // as on the real results page: a task that ended before any answer has no score to show
    var none = !(t.attempted > 0);
    box.appendChild(el('div', { class: 'task-head' }, [el('span', { class: 'task-title', text: t.title }), el('span', { class: none ? 'pill pill-off' : 'pill pill-ok', text: none ? 'Not taken' : 'Marked on the phone' })]));
    if (!none) scoreLine(box, t.correct || 0, t.attempted || 0, t.per_minute);
    var stopped = notes.stopWords(t.stop_reason);
    if (stopped) box.appendChild(el('p', { class: 'hint', text: stopped }));
    if (!none) box.appendChild(el('p', { class: 'hint', text: 'Your real count from this demo.' }));
    return box;
  }

  /** The read-aloud task: nothing was recorded, so an example of AI marking, framed and tagged as one. */
  function drawExample(t) {
    var ex = notes.example(t.read);
    var box = el('div', { class: 'task' });
    box.appendChild(el('div', { class: 'task-head' }, [el('span', { class: 'task-title', text: t.title }), el('span', { class: 'pill pill-example', text: 'Example' })]));
    box.appendChild(el('p', { class: 'hint', text: 'The demo did not record you, so there is nothing of yours to mark here. In a real test this block shows the recording, to listen to, and the AI model\'s marks.' }));
    var frame = el('div', { class: 'example', role: 'group', 'aria-label': 'Example of AI marking. Not a real score.' }, [
      el('span', { class: 'example-tag', text: 'Example · not a real score' }),
    ]);
    scoreLine(frame, ex.correct, ex.attempted, ex.per_minute);
    frame.appendChild(el('p', { class: 'hint', text: 'What the AI model sends back: a mark for each item the child was shown.' }));
    var list = el('ul', { class: 'cells' });
    if (t.read && t.read.direction === 'rtl') list.setAttribute('dir', 'rtl');
    ex.cells.forEach(function (c) {
      var m = MARKS[c.mark];
      var show = el('span', { class: 'cell-show', text: c.show });
      if (t.read && t.read.lang === 'ur') show.setAttribute('lang', 'ur');
      list.appendChild(el('li', { class: 'cell cell-' + c.mark }, [
        show,
        el('span', { class: 'cell-mark', 'aria-hidden': 'true', text: m.sign }),
        el('span', { class: 'vh', text: m.word }),
      ]));
    });
    frame.appendChild(list);
    frame.appendChild(el('p', { class: 'key', 'aria-hidden': 'true' }, [
      el('span', {}, [el('b', { text: '✓' }), ' right']), el('span', {}, [el('b', { text: '✗' }), ' wrong']), el('span', {}, [el('b', { text: '–' }), ' not reached']),
    ]));
    box.appendChild(frame);
    return box;
  }

  /** A task of a kind the demo does not usually pick (spoken answers, a story): nothing to show for it. */
  function drawOther(t) {
    var box = el('div', { class: 'task' });
    box.appendChild(el('div', { class: 'task-head' }, [el('span', { class: 'task-title', text: t.title }), el('span', { class: 'pill pill-off', text: 'Not recorded in the demo' })]));
    box.appendChild(el('p', { class: 'hint', text: 'In a real test this task is recorded and marked later. The demo keeps no recording.' }));
    return box;
  }

  function drawResults(d) {
    var child = d.child || {};
    $('who').textContent = (child.first_name || 'Results') + (child.grade ? ' · Grade ' + child.grade : '');
    $('who-sub').textContent = when(new Date());
    var host = $('tasks-body');
    host.textContent = '';
    (d.tasks || []).forEach(function (t) {
      host.appendChild(t.kind === 'marked' ? drawMarked(t) : t.kind === 'example' ? drawExample(t) : drawOther(t));
    });
    var trust = $('trust-body');
    trust.textContent = '';
    // the facts of the published check, in two short paragraphs
    var facts = notes.CAVEAT.slice(1);
    trust.appendChild(el('p', { text: facts.slice(0, 4).join(' ') }));
    trust.appendChild(el('p', { text: facts.slice(4).join(' ') + ' So listen to the recording before you rely on any one score.' }));
  }

  // ---------- messages ----------

  window.addEventListener('message', function (e) {
    if (!page || e.source !== page || e.origin !== location.origin) return;
    var d = e.data;
    if (d && d.type === 'jugnu-demo:hello') { post('coach-ready'); return; }
    if (!d || d.type !== 'jugnu-demo:coach') return;
    if (d.view === 'start') {
      state = { langs: d.langs || [], tests: d.tests || {} };
      if (d.lang && state.langs.indexOf(d.lang) >= 0) pick.lang = d.lang;
      else if (state.langs.length && state.langs.indexOf(pick.lang) < 0) pick.lang = state.langs[0];
      $('load-fail').hidden = true;
      drawForm();
      show('start');
    } else if (d.view === 'results') {
      drawResults(d);
      show('results');
    } else if (d.view === 'fail') {
      $('load-fail').textContent = d.message || 'The test could not be read.';
      $('load-fail').hidden = false;
      $('go').disabled = true;
      show('start');
    }
  });

  document.addEventListener('DOMContentLoaded', function () {
    $('start-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if ($('go').disabled) return;
      post('start', { lang: pick.lang, grade: pick.grade });
    });
    $('again').addEventListener('click', function () { post('again'); });
    // On its own this page has nothing to show: it belongs inside the demo page.
    if (!page) { location.replace('index.html'); return; }
    post('coach-ready');
  });
}());
