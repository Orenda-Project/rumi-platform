/**
 * Brazilian Portuguese (pt-BR) enablement — ported from the Nova Escola
 * instance. Locks in that pt-BR is wired across chat, speech-to-text, the
 * Soniox voice, lesson plans, coaching questions and the language override,
 * the same surfaces French covers. Conversation only (no reading norms here).
 */

jest.mock('../../bot/shared/utils/language-cache', () => ({
  VALID_LANGUAGES: ['en', 'pt-BR'],
  DEFAULT_LANGUAGE: 'en',
}));

describe('Brazilian Portuguese enablement', () => {
  test('is a supported, left-to-right language with a native label', () => {
    const SL = require('../../bot/shared/config/supported-languages');
    expect(SL.isSupported('pt-BR')).toBe(true);
    expect(SL.getLabel('pt-BR')).toMatch(/Português/);
    expect(SL.isRTL('pt-BR')).toBe(false);
  });

  test('has a voice everywhere a voice is picked', () => {
    const { VOICE_MODELS } = require('../../bot/shared/utils/constants');
    const { getTtsConfig } = require('../../bot/shared/config/tts-voices');
    const soniox = require('../../bot/shared/services/tts/languages');
    expect(VOICE_MODELS['pt-BR'].voiceId).toBeTruthy();
    expect(getTtsConfig('pt-BR')).not.toBeNull();
    expect(soniox.sonioxCodeFor('pt-BR')).toBe('pt');
    expect(soniox.sonioxVoiceFor('pt-BR')).toBeTruthy();
  });

  test('chat persona and lesson plans are in Brazilian Portuguese', () => {
    const prompts = require('../../bot/shared/config/language-prompts');
    const gamma = require('../../bot/shared/config/gamma-languages.config');
    const L = require('../../bot/shared/services/pedagogy/lp-localization.service');
    expect(prompts.hasEnhancedPrompt('pt-BR')).toBe(true);
    expect(prompts.buildLanguagePrompt('pt-BR', 'Ana')).toMatch(/BRAZILIAN PORTUGUESE/);
    expect(gamma.getLanguageConfig('pt-BR').promptSuffix).toMatch(/Brazilian Portuguese/);
    expect(L.currencyFor('pt-BR')).toMatch(/Real/);
    expect(L.classroomContextFor('pt-BR')).toBe('Brazilian');
  });

  test('coaching questions get a Brazilian Portuguese profile', () => {
    const { resolveProfile } = require('../../bot/shared/services/coaching/reflective-questions/language-profiles');
    expect(resolveProfile('pt-BR').language).toBe('Brazilian Portuguese');
  });

  test('voice notes in pt-BR are transcribed by Soniox', () => {
    const src = require('fs').readFileSync(require.resolve('../../bot/shared/services/audio.service'), 'utf8');
    const list = src.match(/const SONIOX_LANGUAGES = \[([^\]]*)\]/)[1];
    expect(list).toMatch(/'pt-BR'/);
  });

  test.each(['fale em português', 'switch to portuguese'])('"%s" switches to pt-BR', (text) => {
    const { detectLanguageOverride } = require('../../bot/shared/utils/language-detector');
    expect(detectLanguageOverride(text)).toBe('pt-BR');
  });

  test('the language confirmation is in Portuguese', () => {
    const { confirmationFor } = require('../../bot/shared/services/language-choice.service');
    expect(confirmationFor('pt-BR')).toMatch(/português/);
  });
});
