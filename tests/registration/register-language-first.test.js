/**
 * /register asks for the teacher's language first, then opens the
 * registration form in that language.
 *
 * - A teacher with no locked language gets the language list, and the bot
 *   remembers that a registration is waiting on the answer.
 * - Tapping a language while a registration is waiting opens the form.
 * - A teacher whose language is already locked goes straight to the form.
 */

const mockRedis = new Map();
jest.mock('../../bot/shared/services/cache/railway-redis.service', () => ({
  get: jest.fn(async (k) => (mockRedis.has(k) ? mockRedis.get(k) : null)),
  set: jest.fn(async (k, v) => { mockRedis.set(k, v); return true; }),
  delete: jest.fn(async (k) => { mockRedis.delete(k); return true; }),
}));
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/services/whatsapp.service', () => ({
  sendLanguageSelectionList: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/feature-registration.service', () => ({
  sendNameQuestion: jest.fn().mockResolvedValue(true),
}));

const RegisterLanguageGate = require('../../bot/shared/services/register-language-gate.service');
const WhatsAppService = require('../../bot/shared/services/whatsapp.service');
const FeatureRegistrationService = require('../../bot/shared/services/feature-registration.service');

const FROM = '919812345678';

beforeEach(() => {
  jest.clearAllMocks();
  mockRedis.clear();
});

describe('startRegister', () => {
  test('a teacher with no chosen language is shown the language list first', async () => {
    const user = { id: 'u1', language_locked: false, country: null };

    await RegisterLanguageGate.startRegister(user, FROM, 'en');

    expect(WhatsAppService.sendLanguageSelectionList).toHaveBeenCalledTimes(1);
    expect(WhatsAppService.sendLanguageSelectionList.mock.calls[0][0]).toBe(FROM);
    expect(FeatureRegistrationService.sendNameQuestion).not.toHaveBeenCalled();
    expect(await RegisterLanguageGate.isPending('u1')).toBe(true);
  });

  test('a teacher whose language is locked goes straight to the registration form in that language', async () => {
    const user = { id: 'u2', language_locked: true, preferred_language: 'hi' };

    await RegisterLanguageGate.startRegister(user, FROM, 'hi');

    expect(WhatsAppService.sendLanguageSelectionList).not.toHaveBeenCalled();
    expect(FeatureRegistrationService.sendNameQuestion).toHaveBeenCalledWith(
      'u2', FROM, 'hi', 'text', { variant: 'requested' }
    );
    expect(await RegisterLanguageGate.isPending('u2')).toBe(false);
  });
});

describe('continueIfPending', () => {
  test('choosing a language while a registration is waiting opens the form in the chosen language', async () => {
    await RegisterLanguageGate.startRegister({ id: 'u3', language_locked: false }, FROM, 'en');

    const continued = await RegisterLanguageGate.continueIfPending({ id: 'u3' }, FROM, 'te');

    expect(continued).toBe(true);
    expect(FeatureRegistrationService.sendNameQuestion).toHaveBeenCalledWith(
      'u3', FROM, 'te', 'text', { variant: 'requested' }
    );
    expect(await RegisterLanguageGate.isPending('u3')).toBe(false);
  });

  test('a plain /language change with no registration waiting does nothing more', async () => {
    const continued = await RegisterLanguageGate.continueIfPending({ id: 'u4' }, FROM, 'kn');

    expect(continued).toBe(false);
    expect(FeatureRegistrationService.sendNameQuestion).not.toHaveBeenCalled();
  });

  test('a missing user is ignored', async () => {
    expect(await RegisterLanguageGate.continueIfPending(null, FROM, 'hi')).toBe(false);
  });
});
