/**
 * Reflective questions for Indian-language teachers are written in the
 * language's own script, so the Soniox voice for that language reads them.
 *
 * Seen live: a Hindi teacher's question came back in Roman letters ("jab aapne
 * kaha…") because Hindi had no profile, so the prompt asked for Latin script;
 * the voice table took the Latin text for English and the English voice read it.
 */

jest.mock('jsonrepair', () => ({ jsonrepair: (s) => s }), { virtual: true });
jest.mock('dotenv', () => ({ config: () => ({}) }), { virtual: true });
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const { resolveProfile } = require('../../bot/shared/services/coaching/reflective-questions/language-profiles');
const { buildQuestionPrompt } = require('../../bot/shared/services/coaching/reflective-questions/question-prompt');
const { validateQuestion, buildSafeFallback } = require('../../bot/shared/services/coaching/reflective-questions/guardrails');
const { nativeScript } = require('../../bot/shared/services/tts/languages');

const INDIC = ['hi', 'mr', 'bn', 'te', 'ta', 'kn'];

test.each(INDIC)('%s questions are asked for in the script its voice reads', (code) => {
  const profile = resolveProfile(code);
  expect(profile.script).not.toBe('Latin');
  const voiceScript = nativeScript(code === 'ta' ? 'ta-IN' : code);
  expect(profile.script).toBe(voiceScript);
  expect(buildQuestionPrompt(1, {}, profile, 'Afshan')).toMatch(new RegExp(`ENTIRELY in ${profile.script}`));
});

test('a region-tagged code uses its base language profile', () => {
  expect(resolveProfile('ta-IN')).toMatchObject({ code: 'ta', language: 'Tamil', script: 'Tamil' });
  expect(resolveProfile('hi-IN')).toMatchObject({ code: 'hi', script: 'Devanagari' });
});

test('a Hindi question in Roman letters is caught, so it is regenerated', () => {
  const roman = "Afshan, jab aapne kaha 'Some of you look confused', tab aapke mann mein kya chal raha tha?";
  expect(validateQuestion(roman, {}, 'Afshan', resolveProfile('hi'))).toContain('roman_script');
  const devanagari = 'Afshan, जब आपने कहा "Some of you look confused", तब आपके मन में क्या चल रहा था?';
  expect(validateQuestion(devanagari, {}, 'Afshan', resolveProfile('hi'))).toEqual([]);
});

test('the Hindi safe fallback is in Devanagari, not English', () => {
  const q = buildSafeFallback(1, {}, resolveProfile('hi'));
  expect(q).toMatch(/\p{Script=Devanagari}/u);
  expect(validateQuestion(q, {}, '', resolveProfile('hi'))).toEqual([]);
});

test('an unknown code still resolves to the principle-only fallback', () => {
  expect(resolveProfile('xx')).toMatchObject({ code: 'xx', script: 'Latin' });
  expect(resolveProfile(null)).toMatchObject({ language: 'English', script: 'Latin' });
});

describe('the voice debrief script', () => {
  const GPT5MiniService = require('../../bot/shared/services/gpt5-mini.service');
  const promptFor = async (language) => {
    const create = jest.fn(async () => ({ choices: [{ message: { content: 'script' } }], usage: { completion_tokens: 1 } }));
    Object.defineProperty(GPT5MiniService, 'openai', { configurable: true, get: () => ({ chat: { completions: { create } } }) });
    await GPT5MiniService.summarizeForVoiceDebrief({ analysis: {} }, language);
    return create.mock.calls[0][0].messages[0].content;
  };

  test('a Hindi teacher\'s debrief is asked for in Hindi, in Devanagari (it used to say Urdu)', async () => {
    const prompt = await promptFor('hi');
    expect(prompt).toMatch(/TARGET LANGUAGE: Hindi — written ENTIRELY in Devanagari/);
    expect(prompt).not.toMatch(/Urdu/);
  });

  test('Urdu and English debriefs keep their language notes', async () => {
    expect(await promptFor('ur')).toMatch(/URDU LANGUAGE NOTES/);
    const en = await promptFor('en');
    expect(en).toMatch(/TARGET LANGUAGE: English\n/);
    expect(en).toMatch(/ENGLISH LANGUAGE NOTES/);
  });
});
