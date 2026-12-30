/**
 * The page's side of the battery's offline copy (switch sa_engine): registers /sa/sw.js (scope /sa/) and asks it to
 * keep this session's battery file and Jugnu's clips for this language, then says whether the phone can lose the
 * network now.
 *
 *   SAE.offline.urls(battery, lang, base) → the clip URLs the session can play
 *   SAE.offline.lineUrls(battery, lang, base) → the clips of the engine's own lines (battery.lines), asked for first
 *   SAE.offline.images(battery, lang) → the picture URLs the session shows (option_images, script.demo_image)
 *   SAE.offline.prepare({ battery_url, battery, lang, base }) → Promise<{ ready, battery, clips, clips_missing, images,
 *     images_missing, why?, sw, held }>
 *     sw = the VERSION of each worker that answered (sa-42+, round 28; names()); held = Promise<the sa-session-* cache the
 *     clips are in, or null>, asked once after the last clip step and capped at 2 s: ready and clips never wait on it.
 *     ready = the engine files, the battery and its pictures are on the phone (a picture task offline has nothing to
 *     tap without them); a clip not on the phone is spoken by the phone's own voice instead (clips_missing counts
 *     them), so it never blocks "ready".
 *   SAE.prepare(battery, { lang, battery_url, base }) → Promise<{ clips_total, clips_cached, voice, persisted, ready,
 *     battery, why? }> — the voice-readiness gate: voice 'clips' when every clip of the session is on the
 *     phone, else 'tts' when the phone has a voice in the session's language, else 'none' (the surface refuses the
 *     start). It asks for persistent storage and keeps sa:voice / sa:persisted for the sink's batch.
 *     The answer also carries prep_ms, prep_bytes, prep_gaveup_stage and prep_missing. Each clip stage waits while its
 *     clips keep arriving and gives up only after 20 s with nothing new (then the phone's own cache is counted).
 *     It carries sw (the VERSION of each worker that answered) and held (a Promise of the session cache, above) too.
 *     Switch sa_voice_stream (battery.ui.voice_stream, OFF by default): when the clips are not all on the phone (no service
 *     worker: WhatsApp's browser on an iPhone; or some did not come), the phone is online and one clip really loads (probe():
 *     200, an audio type, some bytes, a type the phone's <audio> can play), the voice is 'stream': sa-voice.js plays every
 *     clip by its URL, so the child starts. Offline, or that clip does not load, the verdict is as without the switch.
 *     OFF, nothing is fetched and the answer is today's.
 *   SAE.offline.version(worker) → Promise<its VERSION or null> (2 s cap): worker_swap's "to" (sa-page.js swapWatch)
 *   SAE.offline.prepVisit({ forms, part?, fresh?, paused?, onProgress?, chunk? }) → Promise<{ ok, total, cached, missing, bytes,
 *     forms, why? }>
 *     round 8 (switches sa_r8_offline_prep / sa_r8_offline_first, the coach page, while online): every listed battery
 *     (sa.coach.G3.A.ur …) read fresh, then every clip in its language and every picture, onProgress({ done, total,
 *     bytes }) after each chunk. part { block, seed }: only what that child's page runs (the page's pick + rotate,
 *     partOf), so a Start waits for one part, not the whole battery. Jugnu's pictures (ART) come too. A started test
 *     then needs no network. fresh: false keeps a battery already on the phone (no re-read); paused() holds the next
 *     chunk while it says true (a background download giving the line to the Start gate).
 *   SAE.offline.checkVisit({ forms }) → Promise<{ ready, total, cached, why? }>: the same files, looked up on the phone
 *     only (nothing fetched).
 *   SAE.offline.timingUrls(clipUrls, index?) → the timing files of those clips worth asking for (see below); prepare and
 *     prepVisit ask for sa/v5/prompt_timings.json on its own before any clip, and for the v4 word timings last, only
 *     those dashboard/sa/timings.index.json lists (none when it cannot be read).
 *
 * UMD: window.SAE.offline (and SAE.prepare) in the browser, module.exports under Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else { root.SAE = root.SAE || {}; root.SAE.offline = factory(root); root.SAE.prepare = root.SAE.offline.prepareSession; }
}(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var AUDIO_RX = /\.(mp3|m4a|ogg|webm|wav)$/i;

  /** Every audio key in the battery for this language (strings, or {en, ur} picked by lang), as URLs under base. */
  function urls(battery, lang, base) {
    var out = {};
    var b = base == null ? '/' : base;
    function add(k) {
      if (typeof k !== 'string' || !AUDIO_RX.test(k)) return;
      out[/^(https?:)?\//.test(k) ? k : b.replace(/\/?$/, '/') + k] = true;
    }
    (function walk(x, key) {
      if (x == null) return;
      if (typeof x === 'string') { add(x); return; }
      if (Array.isArray(x)) { x.forEach(function (v) { walk(v, key); }); return; }
      if (typeof x === 'object') {
        if (key === 'audio' || key === 'prompt_audio' || key === 'choice_audio') {
          if (typeof x[lang] === 'string') { add(x[lang]); return; }
        }
        for (var k in x) {
          if (!Object.prototype.hasOwnProperty.call(x, k)) continue;
          // A line's audio in the other language is not this session's.
          if ((k === 'en' || k === 'ur') && k !== lang && (key === 'audio' || key === 'prompt_audio')) continue;
          walk(x[k], k);
        }
      }
    }(battery, null));
    return Object.keys(out).sort();
  }

  /**
   * timingUrls(clipUrls, index) → once, beside the v5 clips, sa/v5/prompt_timings.json (round 28: each picker prompt's
   * speech end, which starts the tap clock), first; then the word-timing file beside each v4 clip (sa/v4/<lang>/<key>.json,
   * round 8 item 32: the screens light the words as Jugnu says them) that the timing index lists (index = { ur: [keys],
   * en: [keys] }, dashboard/sa/timings.index.json). Most v4 clips have no timing file, so without the index no v4 timing
   * is named at all (never one beside every clip: each would be a failed fetch). Best effort: a missing one is never
   * "not ready". They go into the session cache with the clips, so a SESSION bump renews them together.
   */
  function timingUrls(list, index) {
    list = list || [];
    var out = [];
    var v5 = list.filter(function (u) { return /\/sa\/v5\/(ur|en)\/[^/]+\.mp3$/.test(u); })[0];
    if (v5) out.push(v5.replace(/\/(ur|en)\/[^/]+\.mp3$/, '/prompt_timings.json'));
    if (!index || typeof index !== 'object') return out;
    var has = {};
    ['ur', 'en'].forEach(function (l) { has[l] = {}; (Array.isArray(index[l]) ? index[l] : []).forEach(function (k) { if (typeof k === 'string') has[l][k] = true; }); });
    list.forEach(function (u) {
      var m = /\/sa\/v4\/(ur|en)\/([^/]+)\.mp3$/.exec(u);
      if (m && has[m[1]][m[2]]) out.push(u.replace(/\.mp3$/, '.json'));
    });
    return out;
  }

  function isV4(u) { return /\/sa\/v4\/(ur|en)\/[^/]+\.mp3$/.test(u); }

  var INDEX_WAIT_MS = 10000;
  /**
   * loadIndex(base) → Promise<{ ur, en } | null>: dashboard/sa/timings.index.json (the v4 clips that have a timing file),
   * read once per call with a time limit; null when it cannot be read (offline, refused, malformed). Never rejects.
   */
  function loadIndex(base) {
    var f = typeof root.fetch === 'function' ? root.fetch.bind(root) : null;
    if (!f) return Promise.resolve(null);
    var u = (base == null ? '/' : base).replace(/\/?$/, '/') + 'sa/timings.index.json';
    return new Promise(function (ok) {
      var t = setTimeout(function () { ok(null); }, INDEX_WAIT_MS);
      Promise.resolve().then(function () { return f(u, { credentials: 'same-origin' }); }).then(function (r) {
        return r && r.ok ? r.json() : null;
      }).then(function (d) {
        clearTimeout(t);
        ok(d && typeof d === 'object' && (Array.isArray(d.ur) || Array.isArray(d.en)) ? d : null);
      }, function () { clearTimeout(t); ok(null); });
    });
  }

  /** The clip URLs of the engine's own lines (battery.lines) for this language. */
  function lineUrls(battery, lang, base) { return urls({ lines: battery && battery.lines }, lang, base); }

  /** The opening's clips: the welcome, the sound check and its help line, and the check words. */
  var OPENING = ['welcome', 'audio_check', 'audio_fail'];
  function openingUrls(battery, lang, base) {
    var l = (battery && battery.lines) || {};
    var pick = {};
    OPENING.forEach(function (k) { if (l[k]) pick[k] = l[k]; });
    return urls({ lines: pick, check_words: battery && battery.check_words }, lang, base);
  }

  var IMG_RX = /^[A-Za-z0-9_./-]+$/;

  /** Every picture in the battery for this language, as URLs from the site root (the way sa-ui.js shows them). */
  function images(battery, lang) {
    var out = {};
    function add(p) {
      if (typeof p !== 'string' || !IMG_RX.test(p) || p.indexOf('..') >= 0) return;
      out['/' + p.replace(/^\/+/, '')] = true;
    }
    ((battery && battery.tasks) || []).forEach(function (t) {
      var o = t && t.option_images;
      if (o && typeof o === 'object') Object.keys(o).forEach(function (k) { add(o[k]); });
      var d = t && t.script && t.script.demo_image;
      if (d && typeof d === 'object') d = d[lang] || d.en || d.ur;
      add(d);
    });
    return Object.keys(out).sort();
  }

  function ask(sw, msg, waitMs) {
    return new Promise(function (ok) {
      var ch = new root.MessageChannel();
      var t = setTimeout(function () { ok(null); }, waitMs || 60000);
      ch.port1.onmessage = function (e) { clearTimeout(t); ok(e.data); };
      sw.postMessage(msg, [ch.port2]);
    });
  }

  // A stage of the Start gate waits while the worker reports progress, and gives up only after STALL_MS with no file kept
  // and no byte received (a slow link is waited for, a dead one is not). There is no total limit. A worker that never
  // reports progress (the previous one, still active while the new one installs) keeps the old fixed window.
  var STALL_MS = 20000;
  var LEGACY_WAIT_MS = 60000;

  /**
   * watch(sw, msg, stat) → Promise<reply | null>: ask with { progress: true }; null when the stage stalled. stat.bytes
   * keeps the most body bytes the stage reported (its answer's, or its last progress when it gave up).
   */
  function watch(sw, msg, stat) {
    return new Promise(function (ok) {
      var ch = new root.MessageChannel();
      var t = null;
      var heard = false;
      var last = { done: 0, bytes: 0, link: null };
      function arm(ms) { clearTimeout(t); t = setTimeout(function () { ok(null); }, ms); }
      arm(LEGACY_WAIT_MS);
      ch.port1.onmessage = function (e) {
        var d = e.data || {};
        if (d.type !== 'progress') { clearTimeout(t); if (stat && d.bytes > (stat.bytes || 0)) stat.bytes = d.bytes; ok(d); return; }
        var moved = (d.done || 0) > last.done || (d.bytes || 0) > last.bytes || (last.link != null && (d.link || 0) > last.link);
        if (!heard || moved) arm(STALL_MS);
        heard = true;
        last = { done: Math.max(last.done, d.done || 0), bytes: Math.max(last.bytes, d.bytes || 0), link: Math.max(last.link || 0, d.link || 0) };
        if (stat && last.bytes > (stat.bytes || 0)) stat.bytes = last.bytes;
      };
      var m = {};
      for (var k in msg) if (Object.prototype.hasOwnProperty.call(msg, k)) m[k] = msg[k];
      m.progress = true;
      sw.postMessage(m, [ch.port2]);
    });
  }

  /** After a stage gave up: which of its urls are really on the phone (caches.match), never "all missing". */
  function kept(list) {
    var c = root.caches;
    if (!c || typeof c.match !== 'function') return Promise.resolve({ missing: list.slice() });
    return Promise.all(list.map(function (u) {
      return Promise.resolve().then(function () { return c.match(u, { ignoreSearch: true }); }).then(function (hit) { return hit ? null : u; }, function () { return u; });
    })).then(function (r) { return { missing: r.filter(Boolean) }; });
  }

  var UPDATE_WAIT_MS = 10000;
  // "Get ready" and its check: an update() still unanswered after this is "not ready" (worker_update_pending), never "none"
  var VISIT_UPDATE_WAIT_MS = 30000;
  /** pending when update() did not answer in time: a new worker may still be on its way. */
  var UNANSWERED = { state: 'update_unanswered' };

  /**
   * reg.update(), then the new worker it finds (or one already installing), followed until it is active, for up to
   * ACTIVE_WAIT_MS. register() with the same script URL never looks for a new worker, so a phone on the previous SESSION
   * used to prepare into the old worker's cache, which the new worker deletes when it activates on the first online child
   * start. → { reg, pending }: pending = that new worker when it is still not active at the bound or its install failed
   * (redundant); null offline (update rejects) or with no new worker. An update check that takes over UPDATE_WAIT_MS gives
   * null for the child page (the active worker as before) and, with strict (Get ready, its check), UNANSWERED after
   * VISIT_UPDATE_WAIT_MS: a slow answer is unknown, and work given to the old worker meanwhile keeps the new one from
   * activating.
   */
  function updated(reg, strict) {
    return new Promise(function (ok) {
      var done = false;
      var found = null;
      var t;
      function finish() { if (done) return; done = true; clearTimeout(t); ok({ reg: reg, pending: found && reg.active !== found ? found : null }); }
      function follow(w) {
        found = w;
        clearTimeout(t);
        t = setTimeout(finish, ACTIVE_WAIT_MS);
        if (w.state === 'activated' || w.state === 'redundant') return finish();
        w.addEventListener('statechange', function () { if (w.state === 'activated' || w.state === 'redundant') finish(); });
      }
      var now = reg.installing || reg.waiting;
      if (now && typeof now.addEventListener === 'function') return follow(now);
      t = setTimeout(function () {
        if (strict && !found) { done = true; return ok({ reg: reg, pending: UNANSWERED }); }
        finish();
      }, strict ? VISIT_UPDATE_WAIT_MS : UPDATE_WAIT_MS);
      Promise.resolve().then(function () { return reg.update(); }).then(function () {
        if (done) return;
        var w = reg.installing || reg.waiting;
        if (!w || typeof w.addEventListener !== 'function') return finish();
        follow(w);
      }, finish);
    });
  }

  /** Why "ready for offline" waits: the new worker is still installing, or its install failed. */
  function pendingWhy(w) { return w.state === 'redundant' ? 'worker_update_failed' : 'worker_update_pending'; }

  /**
   * The engine's registration, without waiting on the network: register() fetches the worker's script, so with no signal it
   * rejects even when the worker is installed and every file is on the phone (round 8, the school with no signal). An
   * active registration is updated first (updated(); out.pending tells the caller a new worker is not active yet); a
   * phone with none registers first.
   */
  function registration(sw, out) {
    var opts = { scope: '/sa/' };
    var fresh = function () { return sw.register('/sa/sw.js', opts); };
    var have = typeof sw.getRegistration === 'function' ? Promise.resolve().then(function () { return sw.getRegistration('/sa/'); }).then(null, function () { return null; }) : Promise.resolve(null);
    return have.then(function (reg) {
      if (reg && reg.active) {
        if (typeof reg.update === 'function') return updated(reg, !!out).then(function (u) { if (out) out.pending = u.pending; return u.reg; });
        Promise.resolve().then(fresh).then(null, function () { /* offline: the installed worker serves */ });
        return reg;
      }
      return fresh();
    });
  }

  // round 28 (device_ready, worker_swap): the page never waits longer than this on a worker's 'held' answer
  var HELD_WAIT_MS = 2000;

  /** Distinct names in order, joined with '+' (two at most, then '+…', never a name cut short); null when there are none. */
  function names(list) {
    var out = [];
    (list || []).forEach(function (n) { if (typeof n === 'string' && n && out.indexOf(n) < 0) out.push(n); });
    if (!out.length) return null;
    return out.length > 2 ? out.slice(0, 2).join('+') + '+…' : out.join('+');
  }

  /** The VERSION of worker w ({ type: 'held' } with no urls), or null: no worker, a build before round 28, or 2 s gone. */
  function version(w) {
    if (!w || typeof w.postMessage !== 'function' || !root.MessageChannel) return Promise.resolve(null);
    return Promise.resolve().then(function () { return ask(w, { type: 'held', urls: [] }, HELD_WAIT_MS); })
      .then(function (r) { return r && typeof r.sw === 'string' ? r.sw : null; }, function () { return null; });
  }

  function prepare(o) {
    var nav = root.navigator;
    if (!nav || !nav.serviceWorker) return Promise.resolve({ ready: false, why: 'no_service_worker' });
    var clips = urls(o.battery, o.lang, o.base);
    // The opening (the welcome, the sound check and its help line, the check words) plays from the first second: it is
    // its own first list, then the engine's other lines, then the task clips (still six at a time on a busy tunnel).
    var open = openingUrls(o.battery, o.lang, o.base).filter(function (u) { return clips.indexOf(u) >= 0; });
    var first = lineUrls(o.battery, o.lang, o.base).filter(function (u) { return open.indexOf(u) < 0; });
    var rest = clips.filter(function (u) { return open.indexOf(u) < 0 && first.indexOf(u) < 0; });
    var pics = images(o.battery, o.lang);
    return registration(nav.serviceWorker)
      .then(function (reg) { return reg && reg.active ? reg : nav.serviceWorker.ready; })
      .then(function (reg) {
        var sw = reg.active || nav.serviceWorker.controller;
        if (!sw) return { ready: false, why: 'no_active_worker' };
        var list = [o.battery_url].filter(Boolean);
        var none = { ok: true, missing: [] };
        // the picker's prompt timings (its tap clock) first, on their own: before any clip, never counted as one
        var early = timingUrls(clips);
        if (early.length) ask(sw, { type: 'prepare', urls: early }).then(null, function () {});
        // the timing index, read meanwhile; the v4 word timings it lists go behind everything else
        var index = clips.some(isV4) ? (o.loadIndex || loadIndex)(o.base) : Promise.resolve(null);
        // each clip stage waits while its clips keep arriving (watch); a stage that stalled is counted on the phone (kept)
        var stat = { opening: {}, lines: {}, rest: {}, battery: {}, images: {} };
        var gaveUp = [];
        function stage(name, list) {
          return watch(sw, { type: 'prepare', urls: list }, stat[name]).then(function (r) {
            if (r) return r;
            gaveUp.push(name);
            return kept(list);
          });
        }
        var opened = open.length ? stage('opening', open) : Promise.resolve(none);
        // The opening is on the phone (or given up on): the page may speak it now (o.onLines, the design decision).
        if (typeof o.onLines === 'function') opened.then(function () { o.onLines(); }, function () { o.onLines(); });
        var said = opened.then(function () { return first.length ? stage('lines', first) : none; });
        var then = said.then(function () { return stage('rest', rest); });
        // where the clips are (device_ready.session): one ask after the last clip step, its own 2 s cap; nothing waits on it
        var held = then.then(function () { return ask(sw, { type: 'held', urls: clips }, HELD_WAIT_MS); })
          .then(function (r) { return r && typeof r.session === 'string' ? r.session : null; }, function () { return null; });
        // the v4 clips' word timings the index lists, behind everything else and never waited on (no index: none)
        Promise.all([then, index]).then(function (r) {
          var timings = timingUrls(clips, r[1]).filter(function (u) { return early.indexOf(u) < 0; });
          return timings.length ? ask(sw, { type: 'prepare', urls: timings }) : null;
        }).then(null, function () {});
        return Promise.all([said, watch(sw, { type: 'prepare', urls: list }, stat.battery), then, watch(sw, { type: 'prepare', urls: pics }, stat.images), opened]).then(function (r) {
          var core = r[1] || { ok: false, missing: list };
          var audio = { missing: (r[4] || { missing: open }).missing.concat((r[0] || { missing: first }).missing, (r[2] || { missing: rest }).missing) };
          var img = r[3] || { ok: false, missing: pics };
          var ready = !!core.ok && img.missing.length === 0;
          var order = ['opening', 'lines', 'rest'];
          var out = { ready: ready, battery: !!core.ok, clips: clips.length - audio.missing.length, clips_missing: audio.missing.length,
            images: pics.length - img.missing.length, images_missing: img.missing.length,
            bytes: Object.keys(stat).reduce(function (n, k) { return n + (stat[k].bytes || 0); }, 0),
            gaveup_stage: order.filter(function (k) { return gaveUp.indexOf(k) >= 0; })[0] || null,
            why: !core.ok ? 'battery_not_cached' : (ready ? undefined : 'images_not_cached'),

            sw: names([r[4], r[0], r[2], r[1], r[3]].map(function (x) { return x && x.sw; })), held: held };
          // sa_voice_stream: the first clip NOT on the phone, for the probe (a clip on the phone answers from its cache)
          if (o.stream === true && audio.missing.length) out.missing_url = audio.missing[0];
          return out;
        });
      })
      .catch(function (e) { return { ready: false, why: String(e && e.message || e) }; });
  }

  var VOICES_WAIT_MS = 1500;

  /** Does the phone speak lang? getVoices() is empty until 'voiceschanged' on some browsers: wait for it, briefly. */
  function hasVoice(speech, lang) {
    if (!speech || typeof speech.getVoices !== 'function') return Promise.resolve(false);
    function match() { return (speech.getVoices() || []).some(function (v) { return String(v.lang || '').toLowerCase().indexOf(lang) === 0; }); }
    if (match()) return Promise.resolve(true);
    if (typeof speech.addEventListener !== 'function') return Promise.resolve(false);
    return new Promise(function (ok) {
      var t = setTimeout(function () { ok(match()); }, VOICES_WAIT_MS);
      speech.addEventListener('voiceschanged', function () { if (match()) { clearTimeout(t); ok(true); } });
    });
  }

  function persist(storage) {
    if (!storage || typeof storage.persist !== 'function') return Promise.resolve(false);
    return Promise.resolve().then(function () { return storage.persist(); }).then(function (v) { return v === true; }, function () { return false; });
  }

  function pick(o, k, dflt) { return o && k in o ? o[k] : dflt; }

  // sa_voice_stream: the probe clip's answer is waited for this long at most (then the verdict is as without the switch)
  var PROBE_WAIT_MS = 8000;

  /** sa_voice_stream is ON for this battery (the server put battery.ui.voice_stream = true on it). */
  function streamOn(battery) { return !!(battery && battery.ui && battery.ui.voice_stream === true); }

  /** Can this phone's <audio> play type (the probe's Content-Type)? No Audio at all: no. */
  function playable(A, type) {
    if (typeof A !== 'function') return false;
    try {
      var a = new A();
      return typeof a.canPlayType === 'function' && a.canPlayType(String(type).split(';')[0].trim().toLowerCase()) !== '';
    } catch (_) { return false; }
  }

  /**
   * probe(url, o) → Promise<boolean>: the clip really loads from where the page will play it: a 200, an audio type (never
   * the portal's own page), some bytes, a type the phone's <audio> can play; within o.probe_ms (PROBE_WAIT_MS). Never rejects.
   * o.fetch / o.Audio are injected by tests; the page uses its own.
   */
  function probe(url, o) {
    var f = o.fetch || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    var A = 'Audio' in o ? o.Audio : root.Audio;
    if (typeof url !== 'string' || !url || !f) return Promise.resolve(false);
    return new Promise(function (ok) {
      var t = setTimeout(function () { ok(false); }, o.probe_ms > 0 ? o.probe_ms : PROBE_WAIT_MS);
      Promise.resolve().then(function () { return f(url, { credentials: 'same-origin' }); }).then(function (res) {
        var type = res && res.headers && typeof res.headers.get === 'function' ? String(res.headers.get('content-type') || '') : '';
        if (!res || !res.ok || res.status !== 200 || !/^audio\//i.test(type)) return false;
        return Promise.resolve(res.arrayBuffer()).then(function (b) { return !!b && b.byteLength > 0 && playable(A, type); });
      }).then(function (v) { clearTimeout(t); ok(v === true); }, function () { clearTimeout(t); ok(false); });
    });
  }

  /** The clip the probe asks for: one not on the phone when the preparation names one, else the opening's first (else any). */
  function probeUrl(c, battery, lang, base) {
    if (c && typeof c.missing_url === 'string' && c.missing_url) return c.missing_url;
    return openingUrls(battery, lang, base)[0] || urls(battery, lang, base)[0] || null;
  }

  /** prepareSession(battery, { lang, battery_url, base, offline?, speech?, storage?, localStorage? }) — see the header. */
  function prepareSession(battery, o) {
    o = o || {};
    var lang = o.lang === 'en' ? 'en' : 'ur';
    var nav = root.navigator;
    var off = o.offline || prepare;
    var speech = pick(o, 'speech', root.speechSynthesis || null);
    var storage = pick(o, 'storage', nav && nav.storage || null);
    var ls = pick(o, 'localStorage', (function () { try { return root.localStorage; } catch (_) { return null; } }()));
    var total = urls(battery, lang, o.base).length;
    var now = function () { return Date.now(); };
    var t0 = now();
    var stream = streamOn(battery);
    var asked = { battery_url: o.battery_url, battery: battery, lang: lang, base: o.base, onLines: o.onLines };
    if (stream) asked.stream = true;
    return Promise.all([
      Promise.resolve().then(function () { return off(asked); }).then(null, function () { return null; }),
      hasVoice(speech, lang).then(null, function () { return false; }),
      persist(storage),
    ]).then(function (r) {
      var c = r[0] || {};
      var cached = typeof c.clips === 'number' ? Math.min(c.clips, total) : 0;
      var voice = total > 0 && cached === total ? 'clips' : (r[1] ? 'tts' : 'none');
      function done(voice) {
        if (ls) { try { ls.setItem('sa:voice', voice); ls.setItem('sa:persisted', String(r[2])); } catch (_) { /* a full or blocked store: the batch says null */ } }
        // the phone's own timing of the preparation (device fields): how long, how many bytes came, the first clip stage that
        // stalled (null: none did), and how many of the session's clips are not on the phone
        return { clips_total: total, clips_cached: cached, voice: voice, persisted: r[2], ready: !!c.ready, battery: !!c.battery, why: c.why,
          prep_ms: now() - t0, prep_bytes: typeof c.bytes === 'number' ? c.bytes : null,
          prep_gaveup_stage: c.gaveup_stage || null, prep_missing: total - cached,
          sw: c.sw || null, held: c.held || Promise.resolve(null) };
      }
      // sa_voice_stream: clips not all on the phone, online, and one clip loads → 'stream' (the clips play by their URL)
      var online = 'online' in o ? o.online !== false : !(nav && nav.onLine === false);
      if (!stream || voice === 'clips' || total === 0 || !online) return done(voice);
      return probe(probeUrl(c, battery, lang, o.base), o).then(function (loads) { return done(loads ? 'stream' : voice); });
    });
  }

  /**
   * partOf(battery, block, seed) → the battery the child's page runs for this block and session: sa-page.js pick() then
   * rotate(), mirrored here because that file boots itself in any page that loads it. The tests pin the two equal
   * (dashboard/tests/sa-r8-offline-prep.service.test.js), so a change there fails here until it is mirrored.
   */
  function partOf(battery, block, seed) {
    return rotatePart(pickPart(battery, block), seed);
  }
  function pickPart(battery, block) {
    var want = null;
    var caps = null;
    if (block && block !== 'full') {
      if (block === 'tower' && Array.isArray(battery.tower)) want = battery.tower;
      else if (block === 'rdf' && Array.isArray(battery.rdf)) { want = battery.rdf; caps = battery.rdf_items || null; }
      else if ((block === 'rdf_auto' || block === 'rdf_manual') && Array.isArray(battery[block])) want = battery[block];
      else if (battery.blocks && Array.isArray(battery.blocks[block])) want = battery.blocks[block];
      else if (battery.islands && Array.isArray(battery.islands[block])) want = battery.islands[block];
    }
    if (!want && Array.isArray(battery.full) && battery.full.length < battery.tasks.length) want = battery.full;
    if (!want) return battery;
    var out = {};
    for (var k in battery) if (Object.prototype.hasOwnProperty.call(battery, k)) out[k] = battery[k];
    var byId = {};
    battery.tasks.forEach(function (t) { byId[t.id] = t; });
    var keepItems = function (items, rule) {
      if (!Array.isArray(items)) return items;
      if (rule > 0) return items.slice(0, rule);
      return items.filter(function (it) { return !it || rule.drop.indexOf(it.id) < 0; });
    };
    out.tasks = want.map(function (id) { return byId[id]; }).filter(Boolean).map(function (t) {
      var rule = caps && caps[t.id];
      var orphan = caps && t.depends_on && t.depends_on.task && want.indexOf(t.depends_on.task) < 0;
      if (!(rule > 0 || (rule && Array.isArray(rule.drop))) && !orphan) return t;
      var c = {};
      for (var j in t) if (Object.prototype.hasOwnProperty.call(t, j)) c[j] = t[j];
      if (orphan) delete c.depends_on;
      if (rule > 0 || (rule && Array.isArray(rule.drop))) {
        c.items = keepItems(t.items, rule);
        if (Array.isArray(t.variants)) c.variants = t.variants.map(function (v) { var w = {}; for (var x in v) if (Object.prototype.hasOwnProperty.call(v, x)) w[x] = v[x]; w.items = keepItems(v.items, rule); return w; });
      }
      return c;
    });
    out.battery_id = battery.battery_id + (block && block !== 'full' ? '#' + block : '');
    return out.tasks.length ? out : battery;
  }
  function hashOf(s) {
    var x = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
    return x;
  }
  function rotatePart(battery, seed) {
    if (!battery || !Array.isArray(battery.tasks) || !battery.tasks.some(function (t) { return Array.isArray(t.variants) && t.variants.length; })) return battery;
    var h = hashOf(String(seed || ''));
    var out = {};
    for (var k in battery) if (Object.prototype.hasOwnProperty.call(battery, k)) out[k] = battery[k];
    out.tasks = battery.tasks.map(function (t) {
      if (!Array.isArray(t.variants) || !t.variants.length) return t;
      var v = t.variants[h % t.variants.length];
      var c = {};
      for (var j in t) if (Object.prototype.hasOwnProperty.call(t, j) && j !== 'variants') c[j] = t[j];
      if (v.passage) c.passage = v.passage;
      c.items = v.items;
      if (v.stop) c.stop = v.stop;
      c.variant = { id: v.id, src: v.src, fielded: v.fielded };
      return c;
    });
    return out;
  }

  /** Jugnu's pictures on the child's screens (sa-ui.js art_base '/wq/' + 'jugnu_' + mood): the worker keeps /wq/ too. */
  var ART = ['celebrate', 'correct', 'hello', 'idle', 'notyet', 'sleep', 'thinking'].map(function (m) { return '/wq/jugnu_' + m + '.webp'; });

  var FORM_NAME_RX = /^sa\.(coach|game)\.[A-Za-z0-9]+(\.[A-Za-z0-9]+)?\.(en|ur)$/;
  var CHUNK = 24;
  var ACTIVE_WAIT_MS = 30000;

  /**
   * The engine's worker, active, as an ask(msg) → Promise<reply>. A page outside /sa/ (the coach page) is never
   * controlled by it, so serviceWorker.ready would never resolve there: wait on the registration's own worker instead.
   */
  function workerAsk(out) {
    var nav = root.navigator;
    if (!nav || !nav.serviceWorker || !root.MessageChannel) return Promise.resolve(null);
    return registration(nav.serviceWorker, out).then(function (reg) {
      if (out) out.reg = reg;
      if (reg.active) return reg.active;
      var w = reg.installing || reg.waiting;
      if (!w) return null;
      return new Promise(function (ok) {
        var t = setTimeout(function () { ok(reg.active || null); }, ACTIVE_WAIT_MS);
        w.addEventListener('statechange', function () {
          if (w.state === 'activated' || reg.active) { clearTimeout(t); ok(reg.active || w); }
          else if (w.state === 'redundant') { clearTimeout(t); ok(reg.active || null); }
        });
      });
    }).then(function (sw) {
      if (out) out.sw = sw;
      return sw ? function (msg) { return ask(sw, msg); } : null;
    }, function () { return null; });
  }

  /**
   * After the work: a worker newer than the one it went to (installing, waiting, or already active) deletes that worker's
   * SESSION cache when it takes over, so what was just kept will not stay. An update() that answered "none" while another
   * page's update was about to find one ends here.
   */
  function replaced(out) {
    var r = out && out.reg;
    if (!r || !out.sw) return false;
    return !!(r.installing || r.waiting || (r.active && r.active !== out.sw));
  }

  /** A worker newer than the one the work goes to (installing, waiting, or another active one), else null. */
  function newerOf(upd) {
    var r = upd && upd.reg;
    if (!r || !upd.sw) return null;
    return r.installing || r.waiting || (r.active && r.active !== upd.sw ? r.active : null);
  }

  /**
   * Wait (up to ACTIVE_WAIT_MS) for the newer worker w to take over → { turn, sw } (start again on it), or { turn, why } when
   * it did not activate in time or its install failed.
   */
  function settle(upd, w) {
    var r = upd.reg;
    function now() { return r.active && r.active !== upd.sw && r.active.state === 'activated' ? r.active : null; }
    return new Promise(function (ok) {
      if (now()) return ok({ turn: true, sw: now() });
      if (w.state === 'redundant') return ok({ turn: true, why: pendingWhy(w) });
      var t = setTimeout(function () { ok(now() ? { turn: true, sw: now() } : { turn: true, why: pendingWhy(w) }); }, ACTIVE_WAIT_MS);
      if (typeof w.addEventListener !== 'function') return;
      w.addEventListener('statechange', function () {
        if (w.state === 'activated' || now()) { clearTimeout(t); ok({ turn: true, sw: now() || w }); }
        else if (w.state === 'redundant') { clearTimeout(t); ok({ turn: true, why: pendingWhy(w) }); }
      });
    });
  }

  /**
   * q, checked before EVERY message: while a newer worker exists nothing is posted; the call waits for it (settle) and
   * rejects with the turn, so the caller starts again on the new worker or answers not ready.
   */
  function guarded(q, upd) {
    return function (msg) {
      var w = newerOf(upd);
      if (!w) return q(msg);
      return settle(upd, w).then(function (turn) { throw turn; });
    };
  }

  /**
   * run(q) once, and again on the new worker when one takes over mid-way (what the old one kept goes with it), at most
   * twice; a newer worker that does not activate → failed(why).
   */
  function onWorker(q, upd, run, failed) {
    var turns = 0;
    function again(e) {
      if (!e || !e.turn) throw e;
      if (e.why || !e.sw || turns++ >= 2) return failed(e.why || 'worker_update_pending');
      upd.sw = e.sw;
      return run(guarded(function (msg) { return ask(e.sw, msg); }, upd)).then(null, again);
    }
    return run(guarded(q, upd)).then(null, again);
  }

  /** A kept battery file (the worker's copy), else null. */
  function readKept(url) {
    var c = root.caches;
    if (!c || typeof c.match !== 'function') return Promise.resolve(null);
    return c.match(url, { ignoreSearch: true }).then(function (r) { return r ? r.json() : null; }).then(null, function () { return null; });
  }

  function formsOf(list) {
    var seen = {};
    return (list || []).filter(function (f) {
      if (typeof f !== 'string' || !FORM_NAME_RX.test(f) || seen[f]) return false;
      seen[f] = true;
      return true;
    });
  }
  function langOf(form) { return /\.en$/.test(form) ? 'en' : 'ur'; }
  function batteryUrl(form) { return '/sa/batteries/' + form + '.json'; }
  /** A battery's own files on the phone: every clip in its language and every picture (of one part when given). */
  function filesOf(battery, form, part) {
    var l = langOf(form);
    var b = part && typeof part === 'object' ? partOf(battery, part.block || null, part.seed || '') : battery;
    return urls(b, l, '/').concat(images(b, l));
  }

  /** prepVisit — see the header. o.ask / o.readBattery are injected by tests. */
  function prepVisit(o) {
    o = o || {};
    var forms = formsOf(o.forms);
    var size = o.chunk > 0 ? o.chunk : CHUNK;
    var progress = typeof o.onProgress === 'function' ? o.onProgress : function () {};
    var read = o.readBattery || readKept;
    var bats = forms.map(batteryUrl);
    var upd = {};
    return (o.ask ? Promise.resolve(o.ask) : workerAsk(upd)).then(function (q) {
      if (!q) return { ok: false, total: 0, cached: 0, missing: 0, bytes: 0, forms: [], why: 'no_service_worker' };
      // a new worker that is not active yet would delete what goes into this one: not ready, the next press waits again
      if (upd.pending) return { ok: false, total: 0, cached: 0, missing: 0, bytes: 0, forms: [], why: pendingWhy(upd.pending) };
      return onWorker(q, upd, function (q) { return prepOn(q, o, forms, bats, size, progress, read, upd); },
        function (why) { return { ok: false, total: 0, cached: 0, missing: 0, bytes: 0, forms: [], why: why }; });
    }).then(null, function (e) { return { ok: false, total: 0, cached: 0, missing: 0, bytes: 0, forms: [], why: String(e && e.message || e) }; });
  }

  /** One pass of prepVisit through q (one worker); a turn (newer worker) rejects out of it. */
  function prepOn(q, o, forms, bats, size, progress, read, upd) {
    var bytes = 0;
    var missingSet = {};
    // fresh: false (the Start gate after a warm-up): a battery on the phone is not read again
    return q(o.fresh === false ? { type: 'prepare', urls: bats } : { type: 'prepare', urls: bats, fresh: bats }).then(function (r) {
      r = r || { missing: bats };
      bytes += r.bytes || 0;
      (r.missing || []).forEach(function (u) { missingSet[u] = true; });
      return Promise.all(bats.map(function (u) { return Promise.resolve().then(function () { return read(u); }).then(null, function () { return null; }); }));
    }).then(function (batteries) {
      var per = forms.map(function (f, i) { return { form: f, files: [bats[i]].concat(batteries[i] ? filesOf(batteries[i], f, o.part) : []), read: !!batteries[i] }; });
      var all = [];
      var inAll = {};
      per.forEach(function (p) { p.files.slice(1).forEach(function (u) { if (!inAll[u]) { inAll[u] = true; all.push(u); } }); });
      // Jugnu's pictures, once for the visit (without them the screens show no Jugnu offline)
      if (forms.length) ART.forEach(function (u) { if (!inAll[u]) { inAll[u] = true; all.push(u); } });
      var total = bats.length + all.length;
      var done = bats.length;
      progress({ done: done, total: total, bytes: bytes });
      // the picker's prompt timings (its tap clock) before any clip, best effort and not a file of the count
      var early = timingUrls(all);
      var index = all.some(isV4) ? (o.loadIndex || loadIndex)('/') : Promise.resolve(null);
      var first = early.length ? q({ type: 'prepare', urls: early }).then(null, function (e) { if (e && e.turn) throw e; }) : Promise.resolve();
      var chunks = [];
      for (var i = 0; i < all.length; i += size) chunks.push(all.slice(i, i + size));
      // paused() (the coach page's Start gate is downloading a child's part): no new chunk until it says false
      var held = typeof o.paused === 'function' ? o.paused : null;
      var waitMs = o.pauseMs > 0 ? o.pauseMs : 400;
      var whileHeld = function () {
        if (!held || !held()) return Promise.resolve();
        return new Promise(function (ok) { setTimeout(ok, waitMs); }).then(whileHeld);
      };
      return chunks.reduce(function (chain, c) {
        return chain.then(whileHeld).then(function () { return q({ type: 'prepare', urls: c }); }).then(function (r) {
          r = r || { missing: c };
          bytes += r.bytes || 0;
          (r.missing || []).forEach(function (u) { missingSet[u] = true; });
          done += c.length;
          progress({ done: done, total: total, bytes: bytes });
        });
      }, first).then(function () { return index; }).then(function (idx) {
        // the v4 clips' word timings the index lists, best effort: what the server has not got is not counted
        var timings = timingUrls(all, idx).filter(function (u) { return early.indexOf(u) < 0; });
        return timings.length ? q({ type: 'prepare', urls: timings }).then(null, function (e) { if (e && e.turn) throw e; }) : null;
      }).then(function () {
        var missing = Object.keys(missingSet).length;
        var out = per.map(function (p) {
          var m = p.files.filter(function (u) { return missingSet[u]; }).length;
          return { form: p.form, ok: p.read && m === 0, files: p.files.length, missing: m };
        });
        var res = { ok: missing === 0 && out.every(function (f) { return f.ok; }), total: total, cached: total - missing, missing: missing, bytes: bytes, forms: out };
        // a newer worker is the reason, ahead of any file count: what this one kept goes when it takes over
        if (replaced(upd)) { res.ok = false; res.why = 'worker_update_pending'; }
        return res;
      });
    });
  }

  /** checkVisit — see the header. Never fetches: a battery not kept counts as its own file missing. */
  function checkVisit(o) {
    o = o || {};
    var forms = formsOf(o.forms);
    var read = o.readBattery || readKept;
    var upd = {};
    return (o.ask ? Promise.resolve(o.ask) : workerAsk(upd)).then(function (q) {
      if (!q) return { ready: false, total: 0, cached: 0, why: 'no_service_worker' };
      if (upd.pending) return { ready: false, total: 0, cached: 0, why: pendingWhy(upd.pending) };
      return onWorker(q, upd, function (q) { return checkOn(q, o, forms, read, upd); },
        function (why) { return { ready: false, total: 0, cached: 0, why: why }; });
    }).then(null, function (e) { return { ready: false, total: 0, cached: 0, why: String(e && e.message || e) }; });
  }

  /** One pass of checkVisit through q (one worker). */
  function checkOn(q, o, forms, read, upd) {
    return Promise.all(forms.map(function (f) { return Promise.resolve().then(function () { return read(batteryUrl(f)); }).then(null, function () { return null; }); }))
      .then(function (batteries) {
        var want = [];
        var seen = {};
        forms.forEach(function (f, i) {
          [batteryUrl(f)].concat(batteries[i] ? filesOf(batteries[i], f, o.part) : []).forEach(function (u) { if (!seen[u]) { seen[u] = true; want.push(u); } });
        });
        if (forms.length) ART.forEach(function (u) { if (!seen[u]) { seen[u] = true; want.push(u); } });
        var chunks = [];
        for (var i = 0; i < want.length; i += 200) chunks.push(want.slice(i, i + 200));
        return Promise.all(chunks.map(function (c) { return q({ type: 'check', urls: c }); })).then(function (rs) {
          var missing = 0;
          rs.forEach(function (r, i) { missing += r ? (r.missing || []).length : chunks[i].length; });
          var ready = want.length > 0 && missing === 0 && batteries.every(Boolean);
          if (replaced(upd)) return { ready: false, total: want.length, cached: want.length - missing, why: 'worker_update_pending' };
          return { ready: ready, total: want.length, cached: want.length - missing };
        });
      });
  }

  return { STALL_MS: STALL_MS, names: names, version: version, urls: urls, lineUrls: lineUrls, openingUrls: openingUrls, images: images, prepare: prepare, prepareSession: prepareSession, hasVoice: hasVoice,
    prepVisit: prepVisit, checkVisit: checkVisit, partOf: partOf, ART: ART, timingUrls: timingUrls, loadIndex: loadIndex, probe: probe };
}));
