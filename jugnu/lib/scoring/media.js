'use strict';

/**
 * Cutting what the model hears out of a recording, with ffmpeg.
 *
 * A phone records webm/opus (Chrome) or mp4 (Safari). The model is given a 16 kHz mono mp3 at 48 kb/s, which is what
 * the marking was measured with. ffmpeg is looked for in this order: FFMPEG_PATH (used alone when set: a wrong path is
 * "no ffmpeg", never a silent fall back), "ffmpeg" on the PATH, then an ffmpeg package if one happens to be installed
 * (@ffmpeg-installer/ffmpeg or ffmpeg-static; neither is a dependency). When there is none, available() says so and
 * the library marks nothing. Nothing is run when this file is loaded.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const { get } = require('../env');

const RECHECK_MS = 30 * 1000;   // how long "no ffmpeg" is believed before looking again (it may have been installed)

/** Does this program run and answer "-version"? */
function works(bin) {
  try { return spawnSync(bin, ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0; } catch (_) { return false; }
}

/** The path of an installed ffmpeg package's binary, if any. */
function packaged() {
  /* eslint-disable global-require */
  try { const m = require('@ffmpeg-installer/ffmpeg'); if (m && m.path && works(m.path)) return m.path; } catch (_) { /* not installed */ }
  try { const m = require('ffmpeg-static'); if (typeof m === 'string' && works(m)) return m; } catch (_) { /* not installed */ }
  /* eslint-enable global-require */
  return null;
}

function createMedia({ env } = {}) {
  let known = null; // { set, path, at }

  /** Where ffmpeg is, or null. A found one is remembered; a missing one is looked for again after a while. */
  function ffmpegPath() {
    const set = get(env, 'ffmpeg') || '';
    if (known && known.set === set && (known.path || Date.now() - known.at < RECHECK_MS)) return known.path;
    let found = null;
    if (set) found = works(set) ? set : null;
    else found = works('ffmpeg') ? 'ffmpeg' : packaged();
    known = { set, path: found, at: Date.now() };
    return found;
  }

  const available = () => Boolean(ffmpegPath());

  function exec(args, options) {
    return new Promise((resolve, reject) => {
      const bin = ffmpegPath();
      if (!bin) { const e = new Error('no_ffmpeg'); e.reason = 'no_ffmpeg'; reject(e); return; }
      execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
        if (err) { err.stderr = String(stderr || '').slice(-400); reject(err); } else resolve({ stdout, stderr: String(stderr || '') });
      });
    });
  }

  const run = (args) => exec(args, {});

  /** ffmpeg's output as bytes (a decode to raw samples); `signal` stops it. */
  const runRaw = (args, signal) => exec(args, { encoding: 'buffer', ...(signal ? { signal } : {}) }).then((r) => r.stdout);

  function tmpFile(ext) {
    return path.join(os.tmpdir(), `jugnu-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  }

  /** Duration in seconds from ffmpeg's own header read. */
  async function probeDuration(file) {
    let stderr = '';
    try { await run(['-hide_banner', '-i', file]); } catch (e) { stderr = e.stderr || ''; }
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
    return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : null;
  }

  /**
   * Duration in seconds by decoding the whole file (the last "time=" ffmpeg reports), for a file whose header has
   * none: a browser's recorder writes webm that way. Slower than probeDuration; null when nothing decodes.
   */
  async function decodedDuration(file) {
    let stderr = '';
    try { ({ stderr } = await run(['-hide_banner', '-nostdin', '-i', file, '-vn', '-f', 'null', '-'])); } catch (e) { stderr = e.stderr || ''; }
    const all = [...String(stderr).matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
    if (!all.length) return null;
    const m = all[all.length - 1];
    const sec = (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]);
    return sec > 0 ? sec : null;
  }

  /** Cut [start, end] seconds to a 16 kHz mono clip; returns { path, base64 }. */
  async function cutClip(file, start, end, format = 'mp3') {
    const out = tmpFile(format);
    const s = Math.max(0, start);
    const args = ['-y', '-loglevel', 'error', '-ss', s.toFixed(2), '-to', Math.max(s + 0.5, end).toFixed(2), '-i', file, '-ar', '16000', '-ac', '1'];
    if (format === 'mp3') args.push('-b:a', '48k');
    args.push(out);
    await run(args);
    const buf = fs.readFileSync(out);
    return { path: out, base64: buf.toString('base64') };
  }

  function cleanup(...files) {
    for (const f of files.flat()) { try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch (_) { /* best effort */ } }
  }

  return { ffmpegPath, available, run, runRaw, tmpFile, probeDuration, decodedDuration, cutClip, cleanup };
}

module.exports = createMedia;
