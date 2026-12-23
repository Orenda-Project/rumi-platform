/**
 * The language form: country first, then that country's languages listed
 * first and every other language after; the choice is applied like a tap on
 * the language list, and the list stays the fallback.
 */

jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const mockDb = { users: {}, updates: [] };
jest.mock('../../bot/shared/config/supabase', () => ({
  from: jest.fn(() => {
    const query = { filters: {} };
    const api = {
      select: () => api,
      update: (values) => { query.update = values; return api; },
      eq: (col, val) => {
        query.filters[col] = val;
        if (query.update) {
          mockDb.updates.push({ ...query });
          return Promise.resolve({ error: null });
        }
        return api;
      },
      limit: () => api,
      maybeSingle: async () => {
        const rows = Object.values(mockDb.users);
        const match = rows.find((u) => Object.entries(query.filters).every(([k, v]) => u[k] === v));
        return { data: match || null, error: null };
      },
    };
    return api;
  }),
}));

const mockApply = jest.fn(async () => true);
jest.mock('../../bot/shared/services/language-choice.service', () => ({
  applyLanguageChoice: (...args) => mockApply(...args),
}));
jest.mock('../../bot/shared/services/messaging/outbound-language-guard', () => ({
  translateLabelsFor: jest.fn(async (_to, labels) => labels),
}));
jest.mock('../../bot/shared/services/flow-encryption.service', () => ({
  handlePing: () => ({ data: { status: 'active' } }),
  createErrorResponse: (message) => ({ error: message }),
}));

const { languagesForCountry, languageOptionsForCountry, COUNTRY_LANGUAGES } = require('../../bot/shared/config/language-groups');
const { SUPPORTED_LANGUAGES } = require('../../bot/shared/config/supported-languages');
const { COUNTRY_CODES } = require('../../bot/shared/config/registration-data');

beforeEach(() => {
  mockDb.users = {};
  mockDb.updates = [];
  mockApply.mockClear();
});

describe('language groups', () => {
  test('Pakistan lists its own languages first, then every other language', () => {
    const { own, others } = languagesForCountry('PK');
    expect(own).toEqual(['ur', 'en', 'pa-PK', 'sd-PK', 'ps-PK', 'bal-PK']);
    expect([...own, ...others].sort()).toEqual([...SUPPORTED_LANGUAGES].sort());
  });

  test('India lists the Indian languages first', () => {
    expect(languagesForCountry('in').own).toEqual(['hi', 'en', 'bn', 'mr', 'te', 'ta-IN', 'kn']);
  });

  test('Brazil leads with Brazilian Portuguese, Sri Lanka with Sri Lankan Tamil', () => {
    expect(languagesForCountry('BR').own[0]).toBe('pt-BR');
    expect(languagesForCountry('LK').own[0]).toBe('ta-LK');
  });

  test('a country without a group gets English first and still every language', () => {
    const { own, others } = languagesForCountry('JP');
    expect(own).toEqual(['en']);
    expect(own.length + others.length).toBe(SUPPORTED_LANGUAGES.length);
  });

  test('every grouped country is a registration country and every code is supported', () => {
    for (const [country, codes] of Object.entries(COUNTRY_LANGUAGES)) {
      expect(COUNTRY_CODES).toContain(country);
      codes.forEach((code) => expect(SUPPORTED_LANGUAGES).toContain(code));
    }
  });

  test('rows fit the Flow dropdown limits and mark the other languages', () => {
    const rows = languageOptionsForCountry('IN');
    expect(rows[0]).toEqual({ id: 'hi', title: 'हिन्दी', description: 'Hindi' });
    expect(rows.find((r) => r.id === 'pt-BR').description).toMatch(/other language/);
    rows.forEach((r) => expect([...r.title].length).toBeLessThanOrEqual(30));
  });
});

describe('countries', () => {
  const { buildCountriesDropdown } = require('../../bot/shared/config/registration-data');

  test('every country fits in one WhatsApp Flow dropdown (200 options)', () => {
    expect(COUNTRY_CODES.length).toBeGreaterThan(190);
    expect(COUNTRY_CODES.length).toBeLessThanOrEqual(200);
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
  });

  test('"*" keeps the named countries on top, then every other country A-Z', () => {
    const rows = buildCountriesDropdown('IN,PK,*');
    expect(rows.slice(0, 2).map((r) => r.id)).toEqual(['IN', 'PK']);
    expect(rows).toHaveLength(COUNTRY_CODES.length);
    const rest = rows.slice(2).map((r) => r.title);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
  });
});

describe('language Flow endpoint', () => {
  const { handleLanguageRequest } = require('../../bot/shared/routes/language-endpoint');

  test('INIT pre-selects a known teacher\'s country and chosen language', async () => {
    mockDb.users.u1 = { id: 'u1', phone_number: '9100', country: 'IN', preferred_language: 'hi', language_locked: true };
    const res = await handleLanguageRequest({ action: 'INIT', flow_token: 'u1:language:1' });
    expect(res.screen).toBe('LANGUAGE');
    expect(res.data.init_country).toBe('IN');
    expect(res.data.init_language).toBe('hi');
    expect(res.data.languages[0].id).toBe('hi');
    expect(res.data.countries.length).toBeGreaterThan(0);
  });

  test('INIT for a new teacher pre-selects nothing and offers every language', async () => {
    mockDb.users.u2 = { id: 'u2', phone_number: '9200', country: null, preferred_language: 'en', language_locked: false };
    const res = await handleLanguageRequest({ action: 'INIT', flow_token: 'u2:language:1' });
    expect(res.data.init_country).toBeUndefined();
    expect(res.data.init_language).toBeUndefined();
    expect(res.data.languages).toHaveLength(SUPPORTED_LANGUAGES.length);
  });

  test('picking a country lists that country\'s languages first', async () => {
    mockDb.users.u2 = { id: 'u2', phone_number: '9200' };
    const res = await handleLanguageRequest({
      action: 'data_exchange', flow_token: 'u2:language:1', data: { trigger: 'country_selected', country: 'pk' },
    });
    expect(res.data.languages.slice(0, 2).map((r) => r.id)).toEqual(['ur', 'en']);
  });

  test('ping answers the health check', async () => {
    expect(await handleLanguageRequest({ action: 'ping' })).toEqual({ data: { status: 'active' } });
  });
});

describe('language form submission', () => {
  const { handleLanguageFlow } = require('../../bot/shared/handlers/language-flow.handler');
  const reply = (body) => ({ interactive: { nfm_reply: { response_json: JSON.stringify(body) } } });

  test('applies the language and saves the country for a teacher without one', async () => {
    mockDb.users.u3 = { id: 'u3', country: null, preferred_language: 'en' };
    const ok = await handleLanguageFlow(reply({ country: 'IN', language: 'hi' }), '9300', 'u3');
    expect(ok).toBe(true);
    expect(mockDb.updates).toEqual([expect.objectContaining({ update: { country: 'IN' } })]);
    expect(mockApply).toHaveBeenCalledWith(expect.objectContaining({ id: 'u3', country: 'IN' }), '9300', 'hi');
  });

  test('keeps a country the teacher already has', async () => {
    mockDb.users.u4 = { id: 'u4', country: 'PK' };
    await handleLanguageFlow(reply({ country: 'IN', language: 'hi' }), '9400', 'u4');
    expect(mockDb.updates).toEqual([]);
  });

  test('ignores an unsupported language', async () => {
    mockDb.users.u5 = { id: 'u5' };
    expect(await handleLanguageFlow(reply({ country: 'IN', language: 'xx' }), '9500', 'u5')).toBe(false);
    expect(mockApply).not.toHaveBeenCalled();
  });
});

describe('sending the form', () => {
  const { sendLanguageForm } = require('../../bot/shared/services/language-form.service');

  test('is skipped without LANGUAGE_FLOW_ID, so the list is sent instead', async () => {
    const sendFlow = jest.fn();
    expect(await sendLanguageForm('9600', sendFlow, '')).toBe(false);
    expect(sendFlow).not.toHaveBeenCalled();
  });

  test('opens the Flow with a token that carries the teacher', async () => {
    mockDb.users.u6 = { id: 'u6', phone_number: '9600' };
    const sendFlow = jest.fn(async () => true);
    expect(await sendLanguageForm('9600', sendFlow, '123')).toBe(true);
    expect(sendFlow.mock.calls[0][0]).toEqual(expect.objectContaining({ flowId: '123', flowToken: expect.stringMatching(/^u6:language:/) }));
  });

  test('falls back to the list when the send fails', async () => {
    mockDb.users.u7 = { id: 'u7', phone_number: '9700' };
    expect(await sendLanguageForm('9700', jest.fn(async () => false), '123')).toBe(false);
  });
});

describe('language Flow JSON', () => {
  const flow = require('../../docs/flows/language-flow.json');
  const screen = flow.screens[0];
  const form = screen.layout.children[0];
  const byName = (name) => form.children.find((c) => c.name === name);

  test('asks for the country first and refreshes the languages when it changes', () => {
    expect(byName('country')['on-select-action'].name).toBe('data_exchange');
    expect(form.children.indexOf(byName('country'))).toBeLessThan(form.children.indexOf(byName('language')));
  });

  test('completes with the country and the language', () => {
    const footer = form.children.find((c) => c.type === 'Footer');
    expect(footer['on-click-action']).toEqual({
      name: 'complete', payload: { country: '${form.country}', language: '${form.language}' },
    });
  });
});
