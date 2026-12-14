/**
 * A coaching failure reaches the teacher in their own language. It used to be
 * one Urdu-then-English text for every teacher, so a Hindi teacher in India
 * read Urdu in Arabic script, which the language guard (English-only) cannot
 * catch.
 */

let mockLanguage = 'hi';
let mockLookupFails = false;
jest.mock('../../bot/shared/config/supabase', () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    single: async () => {
      if (mockLookupFails) throw new Error('db down');
      return { data: { user_id: 't-1' }, error: null };
    },
  };
  return { from: jest.fn(() => chain) };
});
jest.mock('../../bot/shared/utils/language-cache', () => ({
  getUserLanguage: jest.fn(async () => mockLanguage),
}));
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const { coachingErrorMessage } = require('../../bot/shared/services/coaching/coaching-error-message');

beforeEach(() => { mockLookupFails = false; });

test('a Hindi teacher gets the English text (the language guard translates it), never Urdu', async () => {
  mockLanguage = 'hi';
  const text = await coachingErrorMessage('analysis_failed', 'cs-1');
  expect(text).toBe('Sorry, there was an error analyzing your classroom. Please try again.');
  expect(text).not.toMatch(/[؀-ۿ]/);
});

test('an Urdu teacher gets the Urdu text only', async () => {
  mockLanguage = 'ur';
  const text = await coachingErrorMessage('report_failed', 'cs-1');
  expect(text).toMatch(/[؀-ۿ]/);
  expect(text).not.toMatch(/Sorry/);
});

test('when the teacher cannot be looked up the message still goes, in English', async () => {
  mockLookupFails = true;
  expect(await coachingErrorMessage('transcription_failed', 'cs-1')).toMatch(/^Sorry, there was an error transcribing/);
});
