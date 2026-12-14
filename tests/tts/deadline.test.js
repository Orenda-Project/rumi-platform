/**
 * The Soniox time limit grows with the length of the parts, not only their
 * number. Seen live: a Hindi report debrief of two ~400-character parts (about
 * 40 s of speech each) ran past the flat 45 s limit every time, so the
 * teacher got no voice note.
 */

jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const { deadlineFor } = require('../../bot/shared/services/tts');

const provider = { maxConcurrency: 2 };
const chars = (n) => 'क'.repeat(n);

test('a short note keeps the 45 s floor', () => {
  expect(deadlineFor([chars(120)], provider)).toBe(45000);
});

test('two long Hindi parts in one round get the time one long part needs', () => {
  expect(deadlineFor([chars(420), chars(414)], provider)).toBe(Math.ceil(420 / 10) * 1500 + 10000);
  expect(deadlineFor([chars(420), chars(414)], provider)).toBeGreaterThan(45000);
});

test('rounds still multiply: five short parts at two at a time are three rounds', () => {
  expect(deadlineFor(Array(5).fill(chars(100)), provider)).toBe(3 * 30000);
});

test('a caller\'s own deadline is used as given', () => {
  expect(deadlineFor([chars(900)], provider, 20000)).toBe(20000);
});
