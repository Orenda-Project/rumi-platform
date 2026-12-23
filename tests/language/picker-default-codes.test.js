/**
 * The language list offered before a teacher's country is known is a
 * deployment setting (LANGUAGE_PICKER_DEFAULT), not a list fixed in code.
 */

const { pickerDefaultCodes } = require('../../bot/shared/config/supported-languages');

describe('pickerDefaultCodes', () => {
  test('unset keeps the built-in list', () => {
    expect(pickerDefaultCodes({})).toEqual(['en', 'ur', 'pa-PK', 'sd-PK', 'ps-PK', 'bal-PK', 'ta-LK', 'ar', 'es']);
  });

  test('LANGUAGE_PICKER_DEFAULT names the deployment\'s own list, in order', () => {
    expect(pickerDefaultCodes({ LANGUAGE_PICKER_DEFAULT: 'en,hi,ur,bn,mr,te,ta-IN,kn' }))
      .toEqual(['en', 'hi', 'ur', 'bn', 'mr', 'te', 'ta-IN', 'kn']);
  });

  test('unknown codes are dropped; a list left empty falls back to the built-in one', () => {
    expect(pickerDefaultCodes({ LANGUAGE_PICKER_DEFAULT: ' fr , xx, es ' })).toEqual(['fr', 'es']);
    expect(pickerDefaultCodes({ LANGUAGE_PICKER_DEFAULT: 'xx,yy' })).toHaveLength(9);
  });
});
