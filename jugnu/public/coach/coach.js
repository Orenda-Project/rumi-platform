/**
 * The coach's start page: pick the child's grade, the language Jugnu speaks and the part of the test, check the
 * microphone once on this device, then open the child's page. Plain browser JavaScript, nothing loaded from elsewhere.
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var LANG_NAMES = { en: { label: 'English', lang: 'en' }, ur: { label: 'اردو', lang: 'ur' } };
  var LISTEN_MS = 3000;
  var state = null;
  var pick = { grade: 3, lang: 'en', block: 'full' };
  var pending = null; // the test to open once the microphone check is done

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'html') n.innerHTML = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  function remember() { try { localStorage.setItem('jugnu:last', JSON.stringify(pick)); } catch (_) { /* private tab */ } }
  function recall() {
    try {
      var p = JSON.parse(localStorage.getItem('jugnu:last') || 'null');
      if (p && typeof p === 'object') { pick.grade = p.grade || pick.grade; pick.lang = p.lang || pick.lang; pick.block = p.block || pick.block; }
    } catch (_) { /* nothing kept */ }
  }

  /** The test file for the grade and language picked, or null. */
  function formNow() {
    var forms = (state && state.forms) || {};
    var ids = Object.keys(forms).filter(function (id) { return forms[id][pick.lang]; }).sort();
    var exact = ids.filter(function (id) { return forms[id][pick.lang].grades.indexOf(pick.grade) >= 0; })[0];
    var id = exact || ids[0];
    return id ? forms[id][pick.lang] : null;
  }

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

  function drawForm() {
    chips($('grades'), state.grades.map(function (g) { return { value: g, label: String(g) }; }), pick.grade, function (g) { pick.grade = g; drawForm(); });
    var langs = state.langs.filter(function (l) { return Object.keys(state.forms).some(function (id) { return state.forms[id][l]; }); });
    if (langs.length && langs.indexOf(pick.lang) < 0) pick.lang = langs[0];
    chips($('langs'), langs.map(function (l) { return { value: l, label: LANG_NAMES[l].label, lang: LANG_NAMES[l].lang }; }), pick.lang, function (l) { pick.lang = l; drawForm(); });

    var f = formNow();
    var go = $('go');
    if (!f) {
      $('blocks').textContent = '';
      $('block-hint').textContent = 'No test file was found. In a terminal, run: node jugnu/build-test.js';
      go.disabled = true;
      return;
    }
    var parts = [{ value: 'full', label: 'Whole test', sub: tasksWord(f.tasks) }].concat(f.blocks.map(function (b) {
      return { value: b.id, label: (b.name && b.name.en) || b.id, sub: tasksWord(b.tasks) };
    }));
    if (!parts.some(function (p) { return p.value === pick.block; })) pick.block = 'full';
    chips($('blocks'), parts, pick.block, function (b) { pick.block = b; drawForm(); });
    $('block-hint').textContent = pick.block === 'full'
      ? 'The whole test is long for one sitting. Most children do one part at a time.'
      : 'About 5 to 10 minutes.';
    go.disabled = false;
    remember();
  }

  function drawMarking() {
    var s = state.scoring;
    var host = $('marking-body');
    host.textContent = '';
    if (s.ready && s.problem) {
      var said = {
        key_refused: 'The model provider refused the key. Check OPENROUTER_API_KEY in jugnu/.env, then start Jugnu again.',
        no_credit: 'The key has no credit left. Add credit at the model provider.',
        model_not_found: 'The model provider does not know the model named in JUGNU_MODEL.',
        busy: 'The model provider is busy. Recordings will be tried again.',
        provider_down: 'The model provider had a problem of its own. Recordings will be tried again.',
        no_connection: 'Jugnu could not reach the model provider. Check the internet connection.',
      }[s.problem];
      if (said) {
        host.appendChild(el('p', {}, [el('span', { class: 'pill pill-stop', text: 'AI marking is not working' })]));
        host.appendChild(el('p', { text: said }));
        host.appendChild(el('p', { class: 'hint', text: 'Tests still run, and the recordings are kept. Nothing is lost: they can be marked once this is fixed.' }));
        return;
      }
    }
    if (s.ready) {
      host.appendChild(el('p', {}, [el('span', { class: 'pill pill-ok', text: 'AI marking is on' })]));
      host.appendChild(el('p', { text: 'Tap and typed answers are marked on the phone. Read-aloud recordings are sent to an AI model (' + (s.model || 'set in your settings') + ', through OpenRouter) and marked a few seconds after the test.' }));
      host.appendChild(el('p', { class: 'hint', text: 'AI marks are estimates. Listen to the recording before you rely on one child\'s score.' }));
      return;
    }
    var miss = s.missing || [];
    host.appendChild(el('p', {}, [el('span', { class: 'pill pill-off', text: 'AI marking is off' })]));
    host.appendChild(el('p', { text: 'Everything works without it: tap and typed answers are marked on the phone, and read-aloud tasks are recorded so you can listen to them.' }));
    var d = el('details', {}, [el('summary', { text: 'Turn on AI marking' })]);
    var ol = el('ol');
    if (miss.indexOf('OPENROUTER_API_KEY') >= 0) {
      ol.appendChild(el('li', { html: 'Get a key from <a href="https://openrouter.ai/keys" rel="noopener" target="_blank">openrouter.ai/keys</a>. Marking one test costs a few cents.' }));
      ol.appendChild(el('li', { html: 'In the <code>jugnu</code> folder, make a file called <code>.env</code> with this line: <code>OPENROUTER_API_KEY=your-key</code>' }));
    }
    if (miss.indexOf('ffmpeg') >= 0) {
      ol.appendChild(el('li', { html: 'Install <code>ffmpeg</code>, which prepares the recordings. macOS: <code>brew install ffmpeg</code>. Ubuntu: <code>sudo apt install ffmpeg</code>. Windows: <code>winget install ffmpeg</code>.' }));
    }
    ol.appendChild(el('li', { html: 'Stop Jugnu (Ctrl+C) and start it again. Tests you already recorded can then be marked from their results page.' }));
    d.appendChild(ol);
    d.appendChild(el('p', { class: 'hint', text: 'With AI marking on, each recording is sent to the model provider you chose. Check that this is allowed where you work before you record children.' }));
    host.appendChild(d);
  }

  function drawPhone() {
    var host = $('phone-body');
    host.textContent = '';
    if (state.phone_link) {
      var box = el('div', { class: 'qr' });
      try { box.appendChild(el('div', { html: window.JugnuQR.svg(state.phone_link, 200) })); } catch (_) { /* the link below still works */ }
      box.appendChild(el('div', {}, [
        el('p', { text: 'Scan this with the phone\'s camera. The test then runs on the phone, and the results appear here.' }),
        el('p', { class: 'qr-link' }, [el('a', { href: state.phone_link, text: state.phone_link })]),
        el('p', { class: 'hint', text: 'The link is private and stops working when you close Jugnu.' }),
      ]));
      host.appendChild(box);
      return;
    }
    host.appendChild(el('p', { text: 'Right now Jugnu runs in this browser, on this computer. A phone needs a secure (https) link before its microphone will work.' }));
    host.appendChild(el('p', { html: 'Stop Jugnu and start it like this to get a private link and a code to scan:' }));
    host.appendChild(el('pre', {}, [el('code', { text: 'node jugnu/server.js --phone' })]));
  }

  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function partName(s) {
    if (!s.block || s.block === 'full') return 'Whole test';
    var forms = state.forms || {};
    var hit = null;
    Object.keys(forms).forEach(function (id) {
      var f = forms[id][s.lang];
      if (f && f.form === s.form) f.blocks.forEach(function (b) { if (b.id === s.block) hit = (b.name && b.name.en) || b.id; });
    });
    return hit || s.block;
  }

  function drawPast() {
    var host = $('past-body');
    host.textContent = '';
    var list = state.sessions || [];
    $('export').hidden = !list.length;
    if (!list.length) { host.appendChild(el('p', { class: 'soft', text: 'No tests yet.' })); return; }
    var ul = el('ul', { class: 'list' });
    list.forEach(function (s) {
      var a = el('a', { class: 'item', href: '/coach/results.html?s=' + encodeURIComponent(s.id) }, [
        el('span', { class: 'item-main' }, [
          el('span', { class: 'item-name', text: (s.first_name || 'No name') + (s.grade ? ' · Grade ' + s.grade : '') }),
          el('span', { class: 'item-sub', text: partName(s) + ' · ' + when(s.created_at) }),
        ]),
        el('span', { 'aria-hidden': 'true', text: '›' }),
      ]);
      ul.appendChild(el('li', {}, [a]));
    });
    host.appendChild(ul);
  }

  function fail(words) { var n = $('start-fail'); n.textContent = words; n.hidden = false; }

  function open(test) { window.location.assign(test.play_url); }

  function micState() {
    try { return window.SAE && window.SAE.mic ? window.SAE.mic.state() : 'unknown'; } catch (_) { return 'unknown'; }
  }
  function canRecord() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder); }

  function showMic(test) {
    pending = test;
    $('start-form').hidden = true;
    $('mic').hidden = false;
    $('mic-skip').hidden = true;
    $('mic-say').textContent = '';
    if (!canRecord()) {
      $('mic-say').textContent = window.isSecureContext
        ? 'This browser cannot record. Try Chrome or Safari.'
        : 'This address is not secure, so the browser will not allow the microphone. Use the https phone link, or open Jugnu on the computer it runs on.';
      $('mic-go').disabled = true;
      $('mic-skip').hidden = false;
    }
    $('mic-go').focus();
  }

  function listen() {
    var say = $('mic-say');
    var bar = $('meter-bar');
    var btn = $('mic-go');
    btn.disabled = true;
    say.textContent = 'Listening… say a few words.';
    bar.style.transition = 'width ' + LISTEN_MS + 'ms linear';
    bar.style.width = '100%';
    window.SAE.mic.probe(LISTEN_MS, { ios: true }).then(function (r) {
      bar.style.transition = 'none';
      bar.style.width = '0';
      window.SAE.mic.remember(r.ok, r.rms);
      if (r.ok) {
        say.textContent = 'We heard you. The microphone works.';
        setTimeout(function () { open(pending); }, 700);
        return;
      }
      btn.disabled = false;
      btn.textContent = 'Try again';
      $('mic-skip').hidden = false;
      say.textContent = r.denied
        ? 'The browser did not allow the microphone. Allow it (the icon beside the address), then try again.'
        : 'We could not hear anything. Move closer or speak up, then try again.';
    });
  }

  function start(ev) {
    ev.preventDefault();
    $('start-fail').hidden = true;
    var go = $('go');
    go.disabled = true;
    fetch('/jugnu/api/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ first_name: $('first-name').value, grade: pick.grade, lang: pick.lang, block: pick.block }),
    }).then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); }).then(function (r) {
      go.disabled = false;
      if (!r.ok) { fail(r.body && r.body.hint ? r.body.hint : 'The test could not be started. Is Jugnu still running?'); return; }
      if (micState() === 'ok') open(r.body); else showMic(r.body);
    }, function () {
      go.disabled = false;
      fail('The test could not be started. Is Jugnu still running?');
    });
  }

  function load() {
    return fetch('/jugnu/api/state', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('state ' + r.status);
      return r.json();
    }).then(function (s) {
      state = s;
      $('load-fail').hidden = true;
      drawForm(); drawMarking(); drawPhone(); drawPast();
    }, function () { $('load-fail').hidden = false; });
  }

  document.addEventListener('DOMContentLoaded', function () {
    recall();
    $('start-form').addEventListener('submit', start);
    $('mic-go').addEventListener('click', listen);
    $('mic-skip').addEventListener('click', function () { if (pending) open(pending); });
    load();
    // Coming back from a test with the Back button: show the list as it is now.
    window.addEventListener('pageshow', function (e) { if (e.persisted) { $('start-form').hidden = false; $('mic').hidden = true; load(); } });
  });
}());
