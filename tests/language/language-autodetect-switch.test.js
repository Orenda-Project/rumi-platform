/**
 * RUMI_FEATURE_LANGUAGE_AUTODETECT=off: Rumi never guesses the language.
 *
 * With the switch off, replies always use the teacher's chosen language and
 * nothing (message content, a coaching recording) may change it; only an
 * explicit /language choice does. A locked language is never changed
 * automatically, whatever the switch says.
 */

const overrides = require('../../bot/shared/config/feature-overrides');
const { isAutoDetectEnabled, mayAutoChangeLanguage, autoDetectRows } = require('../../bot/shared/config/language-policy');

afterEach(() => {
  overrides.load({});
});

describe('isAutoDetectEnabled', () => {
  test('is on by default', () => {
    overrides.load({});
    expect(isAutoDetectEnabled()).toBe(true);
  });

  test('RUMI_FEATURE_LANGUAGE_AUTODETECT=off turns it off', () => {
    overrides.load({ RUMI_FEATURE_LANGUAGE_AUTODETECT: 'off' });
    expect(isAutoDetectEnabled()).toBe(false);
  });
});

describe('mayAutoChangeLanguage', () => {
  test('an unlocked teacher may be auto-switched while detection is on', () => {
    overrides.load({});
    expect(mayAutoChangeLanguage({ language_locked: false })).toBe(true);
  });

  test('a locked language is never changed automatically', () => {
    overrides.load({});
    expect(mayAutoChangeLanguage({ language_locked: true })).toBe(false);
  });

  test('with detection off, nobody is auto-switched', () => {
    overrides.load({ RUMI_FEATURE_LANGUAGE_AUTODETECT: 'off' });
    expect(mayAutoChangeLanguage({ language_locked: false })).toBe(false);
  });

  test('the language list offers Auto-detect only while detection is on', () => {
    const row = { id: 'lang_auto', title: 'Auto-detect' };
    overrides.load({});
    expect(autoDetectRows(row)).toEqual([row]);
    overrides.load({ RUMI_FEATURE_LANGUAGE_AUTODETECT: 'off' });
    expect(autoDetectRows(row)).toEqual([]);
  });

  test('an unknown user follows the switch', () => {
    overrides.load({});
    expect(mayAutoChangeLanguage(null)).toBe(true);
    overrides.load({ RUMI_FEATURE_LANGUAGE_AUTODETECT: 'off' });
    expect(mayAutoChangeLanguage(null)).toBe(false);
  });
});
