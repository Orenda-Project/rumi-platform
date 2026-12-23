/**
 * /reset lets a listed demo tester run the first-time experience again
 * (DEMO_RESET_NUMBERS). Everyone else's /reset is an ordinary message.
 */

const mockUpdates = [];
jest.mock('../../bot/shared/config/supabase', () => {
  const chain = {
    update: (patch) => { mockUpdates.push(patch); return chain; },
    eq: async () => ({ error: null }),
  };
  return { from: jest.fn(() => chain) };
});
jest.mock('../../bot/shared/services/cache/railway-redis.service', () => ({
  delete: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/utils/language-cache', () => ({
  clearUserLanguageCache: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/services/whatsapp.service', () => ({
  sendMessage: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/messaging/outbound-language-guard', () => ({
  forget: jest.fn(),
}));

const DemoReset = require('../../bot/shared/services/demo-reset.service');
const redisService = require('../../bot/shared/services/cache/railway-redis.service');
const WhatsAppService = require('../../bot/shared/services/whatsapp.service');

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdates.length = 0;
});

describe('isAllowed', () => {
  const env = { DEMO_RESET_NUMBERS: '+92 304 5165405, mtx:15550100001' };

  test('a listed phone number matches however it is written', () => {
    expect(DemoReset.isAllowed('923045165405', env)).toBe(true);
  });

  test('a listed channel identifier matches exactly', () => {
    expect(DemoReset.isAllowed('mtx:15550100001', env)).toBe(true);
  });

  test('anyone else, or no list at all, is refused', () => {
    expect(DemoReset.isAllowed('919812345678', env)).toBe(false);
    expect(DemoReset.isAllowed('923045165405', {})).toBe(false);
    expect(DemoReset.isAllowed('', env)).toBe(false);
  });
});

describe('reset', () => {
  test('clears name, registration, language, country and region, and the onboarding caches', async () => {
    expect(await DemoReset.reset({ id: 'u1' }, '923045165405')).toBe(true);

    expect(mockUpdates[0]).toEqual(expect.objectContaining({
      first_name: null,
      registration_completed: false,
      language_locked: false,
      preferred_language: 'en',
      country: null,
      region: null,
    }));
    expect(redisService.delete).toHaveBeenCalledWith('onboarding:first_contact_offered:u1');
    expect(redisService.delete).toHaveBeenCalledWith('register:awaiting_language:u1');
    expect(WhatsAppService.sendMessage.mock.calls[0][1]).toMatch(/say Hi/);
  });

  test('with no user yet there is nothing to reset', async () => {
    expect(await DemoReset.reset(null, '923045165405')).toBe(false);
    expect(mockUpdates).toHaveLength(0);
  });
});
