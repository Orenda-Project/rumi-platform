/**
 * Language policy — whether Rumi may choose or change a teacher's language
 * on its own.
 *
 * Automatic detection (from message content, a voice note, or a coaching
 * recording) is on by default. RUMI_FEATURE_LANGUAGE_AUTODETECT=off turns it
 * off for a deployment: replies then always use the teacher's chosen language,
 * and only an explicit /language choice changes it. A teacher who chose a
 * language (language_locked) is never switched automatically either way.
 */

const overrides = require('./feature-overrides');

const AUTODETECT_FEATURE_ID = 'language_autodetect';

/** @returns {boolean} whether automatic language detection is switched on */
function isAutoDetectEnabled() {
  return overrides.isEnabled(AUTODETECT_FEATURE_ID);
}

/**
 * @param {{ language_locked?: boolean } | null | undefined} user
 * @returns {boolean} whether Rumi may change this teacher's language without them asking
 */
function mayAutoChangeLanguage(user) {
  if (!isAutoDetectEnabled()) return false;
  return !(user && user.language_locked === true);
}

/**
 * The language list's "Auto-detect" row, or nothing when detection is off,
 * so a teacher is never offered a choice the deployment has switched off.
 *
 * @template T
 * @param {T} row - The channel's Auto-detect row
 * @returns {T[]} [row] when detection is on, [] when it is off
 */
function autoDetectRows(row) {
  return isAutoDetectEnabled() ? [row] : [];
}

module.exports = { isAutoDetectEnabled, mayAutoChangeLanguage, autoDetectRows, AUTODETECT_FEATURE_ID };
