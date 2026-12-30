'use strict';

/**
 * Small file helpers. A file is always written whole to a temporary name beside it and then renamed over the old one,
 * so a reader never sees half a file and a crash leaves either the old file or the new one.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Children's answers and recordings: readable by the account that runs Jugnu and by nobody else on the computer.
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  return dir;
}

const tmpName = (file) => `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;

function writeFileAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = tmpName(file);
  try {
    fs.writeFileSync(tmp, data, { mode: FILE_MODE });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* nothing was written */ }
    throw e;
  }
}

// One line, no indent: an indented file grows with every level of nesting in what a phone sends.
const writeJson = (file, value) => writeFileAtomic(file, `${JSON.stringify(value)}\n`);

/** The file's JSON; null when it is missing or cannot be read. */
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
  try { return JSON.parse(text); } catch (_) { return null; }
}

module.exports = { ensureDir, tmpName, writeFileAtomic, writeJson, readJson, DIR_MODE, FILE_MODE };
