/**
 * The coach's results page for one test: what the child did in each task, the recordings to listen to, and where
 * the marking stands. It keeps asking the server until the test is saved and the marking has finished.
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var id = new URLSearchParams(location.search).get('s') || '';
  var POLL_MS = 2500;
  var timer = null;
  var polls = 0;
  var drained = false;

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  // Why a task ended, in the runner's own words (sa-core.js), as a sentence for the coach.
  var STOPS = {
    time_up: 'The time ran out.',
    early_stop_first_line: 'Stopped early: the first items were all missed, so Jugnu moved on.',
    consecutive_errors: 'Stopped early after several wrong answers in a row.',
    early_stop_silence: 'Stopped early: Jugnu heard no voice for a while.',
    stopped_early: 'The child stopped before the end.',
    coach_end: 'Ended by the coach.',
    end_section: 'Ended by the coach.',
    skipped_end_section: 'Not taken: the coach ended this part.',
    skipped_incomplete: 'Not taken: an earlier task in this part was not finished.',
    skipped_level2: 'Not taken: the easier sums came first, and none was right.',
    skipped_no_first_line: 'Not taken: too little of the story was read to ask about it.',
    mic_unavailable: 'Not taken: the microphone was not working.',
    assets_unavailable: 'Not taken: a picture it needs would not load.',
  };

  // What the model provider said the last time it was asked, as a sentence the coach can act on.
  var PROBLEMS = {
    key_refused: 'The model provider refused the key. Check OPENROUTER_API_KEY in jugnu/.env, then start Jugnu again.',
    no_credit: 'The key has no credit left. Add credit at the model provider, then try again.',
    model_not_found: 'The model provider does not know the model named in JUGNU_MODEL. Check the name, then start Jugnu again.',
    busy: 'The model provider is busy. Wait a minute, then try again.',
    provider_down: 'The model provider had a problem of its own. Try again in a few minutes.',
    no_connection: 'Jugnu could not reach the model provider. Check the internet connection, then try again.',
  };
  var REASONS = {
    model_failed: 'The AI model did not give a usable answer.',
    recording_missing: 'The recording was not found on this computer.',
    clip_failed: 'The recording could not be read. Is ffmpeg installed?',
    timeout: 'Marking took too long and was stopped.',
  };

  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  /** One task's numbers, whoever marked it. */
  function numbersOf(t) {
    var s = t.summary || {};
    return {
      by: s.marked_by || null,
      attempted: num(s.attempted != null ? s.attempted : t.attempted),
      correct: num(s.correct != null ? s.correct : t.correct),
      perMinute: num(s.per_minute != null ? s.per_minute : t.itemsPerMin),
      stopped: s.stopped || t.stopReason || null,
    };
  }

  function pillFor(t, n, scoring) {
    var st = scoring && scoring.tasks && scoring.tasks[t.taskId || t.id];
    // a task that ended before any answer has nothing that was marked
    if (n.attempted === 0 && n.by !== 'model') return el('span', { class: 'pill pill-off', text: 'Not taken' });
    if (n.by === 'phone') return el('span', { class: 'pill pill-ok', text: 'Marked on the phone' });
    if (n.by === 'model') return el('span', { class: 'pill pill-ok', text: 'Marked by AI' });
    if (/^skipped|^mic_unavailable$|^assets_unavailable$/.test(String(n.stopped))) return el('span', { class: 'pill pill-off', text: 'Not taken' });
    if (t.recording === 'none') return el('span', { class: 'pill pill-off', text: 'No recording' });
    if (st && st.state === 'failed') return el('span', { class: 'pill pill-stop', text: 'Could not be marked' });
    if (scoring && (scoring.state === 'scoring' || scoring.state === 'waiting')) return el('span', { class: 'pill pill-wait', text: 'Being marked…' });
    return el('span', { class: 'pill pill-off', text: 'Recorded, not marked' });
  }

  function drawTask(t, r) {
    var n = numbersOf(t);
    var tid = t.taskId || t.id;
    var title = (t.title && (t.title.en || t.title.ur)) || tid;
    var box = el('div', { class: 'task' });
    box.appendChild(el('div', { class: 'task-head' }, [el('span', { class: 'task-title', text: title }), pillFor(t, n, r.scoring)]));

    if (n.attempted === 0 && n.by !== 'model') {
      // nothing was answered (the coach ended it, or it was skipped): the reason below says why, and no "0 of 0"
    } else if (n.by === 'model' && n.attempted === 0) {
      // the model found nothing to mark: say so, instead of "0 of 0"
      box.appendChild(el('p', { text: 'The AI heard no reading it could mark in this recording. Listen to it to check.' }));
    } else if (n.correct != null && n.attempted != null) {
      var line = el('div', { class: 'score' }, [
        el('span', { class: 'score-n', text: String(n.correct) }),
        el('span', { class: 'score-of', text: 'correct of ' + n.attempted + ' tried' }),
      ]);
      if (n.perMinute != null) line.appendChild(el('span', { class: 'score-of', text: '· ' + n.perMinute + ' a minute' }));
      box.appendChild(line);
      var pct = n.attempted > 0 ? Math.max(0, Math.min(100, Math.round((n.correct / n.attempted) * 100))) : 0;
      var bar = el('div', { class: 'bar', role: 'img', 'aria-label': pct + ' percent correct' }, [el('span')]);
      bar.firstChild.style.width = pct + '%';
      box.appendChild(bar);
    }
    if (n.stopped && STOPS[n.stopped]) box.appendChild(el('p', { class: 'hint', text: STOPS[n.stopped] }));

    var recs = (r.recordings && r.recordings[tid]) || [];
    recs.forEach(function (rec, i) {
      var src = '/jugnu/api/sessions/' + encodeURIComponent(id) + '/audio/' + encodeURIComponent(tid) + (rec.itemId ? '/' + encodeURIComponent(rec.itemId) : '');
      if (recs.length > 1) box.appendChild(el('p', { class: 'hint', text: 'Answer ' + (i + 1) }));
      box.appendChild(el('audio', { controls: '', preload: 'none', src: src, 'aria-label': 'Recording: ' + title }));
    });
    return box;
  }

  function drawMarking(r) {
    var s = r.scoring || {};
    var host = $('marking-body');
    var hasRec = Object.keys(r.recordings || {}).length > 0;
    host.textContent = '';
    $('marking').hidden = false;
    if (s.state === 'done') {
      if (!hasRec) { $('marking').hidden = true; return; }
      host.appendChild(el('p', {}, [el('span', { class: 'pill pill-ok', text: 'Marking finished' })]));
      host.appendChild(el('p', { class: 'hint', text: 'AI marks are estimates. They are good for a group\'s average and can be several items off for one child, so listen to the recording before you rely on a single score.' }));
      return;
    }
    if (s.state === 'scoring' || s.state === 'waiting') {
      host.appendChild(el('div', { class: 'saving' }, [el('span', { class: 'spin', 'aria-hidden': 'true' }), el('p', { text: 'Marking the recordings. This takes a few seconds for each one.' })]));
      return;
    }
    if (s.state === 'failed') {
      host.appendChild(el('p', {}, [el('span', { class: 'pill pill-stop', text: 'Some recordings could not be marked' })]));
      host.appendChild(el('p', { text: PROBLEMS[s.problem] || REASONS[s.why] || (s.why ? 'Reason: ' + String(s.why).replace(/_/g, ' ') + '.' : 'The AI model did not answer.') }));
      var again = el('button', { class: 'plain', type: 'button', text: 'Try marking again' });
      again.addEventListener('click', mark);
      host.appendChild(again);
      return;
    }
    // off
    if (!hasRec) { $('marking').hidden = true; return; }
    host.appendChild(el('p', {}, [el('span', { class: 'pill pill-off', text: 'AI marking is off' })]));
    host.appendChild(el('p', { text: 'The read-aloud tasks were recorded, and you can listen to them below. They are not marked yet.' }));
    host.appendChild(el('p', { class: 'hint' }, ['To have them marked, turn on AI marking (see the ', el('a', { href: '/coach/#marking', text: 'start page' }), '), then come back and press the button.']));
    var b = el('button', { class: 'plain', type: 'button', text: 'Mark the recordings now' });
    b.addEventListener('click', mark);
    host.appendChild(b);
  }

  function draw(r) {
    var child = r.child || {};
    var s = r.session || {};
    $('who').textContent = (child.first_name || 'Results') + (child.grade ? ' · Grade ' + child.grade : '');
    $('who-sub').textContent = when(s.startedAt || s.created_at || s.endedAt);
    document.title = 'Jugnu: ' + (child.first_name || 'results');

    var tasks = r.tasks || [];
    var ended = s.status === 'completed' || !!s.endedAt;
    $('saving').hidden = ended || polls > 12;
    $('saving-say').textContent = tasks.length ? 'Saving the test… ' + tasks.length + (tasks.length === 1 ? ' task' : ' tasks') + ' so far.' : 'Saving the test…';

    $('tasks').hidden = !tasks.length;
    var host = $('tasks-body');
    // Keep a recording that is playing: only redraw when something changed.
    var sig = JSON.stringify([tasks, r.recordings, r.scoring]);
    if (host.getAttribute('data-sig') !== sig) {
      host.setAttribute('data-sig', sig);
      host.textContent = '';
      tasks.forEach(function (t) { host.appendChild(drawTask(t, r)); });
      drawMarking(r);
    }
    if (!tasks.length && ended) {
      $('load-fail').textContent = 'This test has no answers. It may have been ended before the first task.';
      $('load-fail').hidden = false;
    }
    $('delete').hidden = false;

    var st = (r.scoring && r.scoring.state) || 'off';
    var busy = !ended || st === 'scoring' || st === 'waiting';
    if (busy && polls < 240) timer = setTimeout(load, POLL_MS);
  }

  function load() {
    polls += 1;
    fetch('/jugnu/api/sessions/' + encodeURIComponent(id) + '/results', { cache: 'no-store' }).then(function (res) {
      if (res.status === 404) throw new Error('gone');
      if (!res.ok) throw new Error('server');
      return res.json();
    }).then(draw, function (e) {
      $('saving').hidden = true;
      $('load-fail').textContent = e.message === 'gone'
        ? 'This test was not found. It may have been deleted.'
        : 'Jugnu\'s server did not answer. Is it still running? Reload this page once it is.';
      $('load-fail').hidden = false;
    });
  }

  function mark() {
    fetch('/jugnu/api/sessions/' + encodeURIComponent(id) + '/score', { method: 'POST' }).then(function () {
      clearTimeout(timer); polls = 0; $('tasks-body').removeAttribute('data-sig'); setTimeout(load, 600);
    });
  }

  function remove() {
    if (!window.confirm('Delete this test and its recordings from this computer? This cannot be undone.')) return;
    fetch('/jugnu/api/sessions/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () { location.assign('/coach/'); });
  }

  /**
   * Anything the phone could not send during the test (the internet dropped) is sent now: the child's page has a
   * mode that does only that, loaded here out of sight. It tells this page when it has finished.
   */
  function drain() {
    if (drained) return;
    drained = true;
    var f = el('iframe', { src: '/sa/play.html?drain=1&embed=1', title: 'Sending saved answers', hidden: '', 'aria-hidden': 'true', tabindex: '-1' });
    f.style.display = 'none';
    window.addEventListener('message', function (e) {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'sa:drained') return;
      clearTimeout(timer); load();
    });
    document.body.appendChild(f);
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
      $('load-fail').textContent = 'This link is not right. Go back to the list of tests.';
      $('load-fail').hidden = false;
      return;
    }
    $('delete').addEventListener('click', remove);
    load();
    drain();
  });
}());
