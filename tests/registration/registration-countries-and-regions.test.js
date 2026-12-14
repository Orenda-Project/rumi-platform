/**
 * Which countries the registration form offers, and which countries get the
 * state/region step.
 *
 * - REGISTRATION_COUNTRIES (comma-separated ISO codes) narrows the country
 *   dropdown for a deployment; unset keeps the full list.
 * - A country with a region list (Pakistan, India) gets REGION_INFO with only
 *   its own regions; every other country skips straight to PROFESSIONAL_INFO.
 */

jest.mock('../../bot/shared/services/cache/railway-redis.service', () => {
  const store = {};
  return {
    get: jest.fn(async (key) => {
      const raw = store[key];
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return raw; }
    }),
    set: jest.fn(async (key, value) => { store[key] = value; }),
    _store: store,
    _clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
  };
});
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const {
  buildCountriesDropdown,
  regionsForCountry,
  COUNTRY_CODES,
} = require('../../bot/shared/config/registration-data');
const {
  handleRegistrationDataExchange,
  handleRegistrationBack,
} = require('../../bot/shared/routes/registration-endpoint');
const redisService = require('../../bot/shared/services/cache/railway-redis.service');

const ids = (rows) => rows.map((r) => r.id);

describe('buildCountriesDropdown (REGISTRATION_COUNTRIES)', () => {
  test('unset offers every country', () => {
    expect(buildCountriesDropdown(undefined)).toHaveLength(COUNTRY_CODES.length);
    expect(buildCountriesDropdown('')).toHaveLength(COUNTRY_CODES.length);
  });

  test('a list narrows the dropdown to those countries, in the order given', () => {
    expect(buildCountriesDropdown('PK,IN')).toEqual([
      { id: 'PK', title: 'Pakistan' },
      { id: 'IN', title: 'India' },
    ]);
  });

  test('is forgiving about case, spaces and unknown codes', () => {
    expect(ids(buildCountriesDropdown(' in , pk ,ZZ'))).toEqual(['IN', 'PK']);
  });

  test('a list of only unknown codes falls back to every country rather than an empty form', () => {
    expect(buildCountriesDropdown('ZZ,QQ')).toHaveLength(COUNTRY_CODES.length);
  });
});

describe('regionsForCountry', () => {
  test('India gets only Indian states', () => {
    const rows = regionsForCountry('IN');
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.every((r) => r.id.startsWith('in_'))).toBe(true);
    expect(ids(rows)).toContain('in_delhi');
  });

  test('Pakistan gets only Pakistani regions', () => {
    const rows = regionsForCountry('PK');
    expect(ids(rows)).toEqual(expect.arrayContaining(['punjab', 'sindh', 'balochistan']));
    expect(rows.some((r) => r.id.startsWith('in_'))).toBe(false);
  });

  test('a country without a region list gets none', () => {
    expect(regionsForCountry('US')).toEqual([]);
    expect(regionsForCountry(undefined)).toEqual([]);
  });
});

describe('registration endpoint routing by country', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    redisService._clear();
  });

  test('an Indian teacher is asked for their state, from Indian states only', async () => {
    const result = await handleRegistrationDataExchange(
      'user-1', 'PERSONAL_INFO', { full_name: 'Priya Sharma', country: 'IN' }, 'tok-in'
    );

    expect(result.screen).toBe('REGION_INFO');
    expect(result.data.regions.length).toBeGreaterThan(0);
    expect(result.data.regions.every((r) => r.id.startsWith('in_'))).toBe(true);
  });

  test('a Pakistani teacher sees Pakistani regions only', async () => {
    const result = await handleRegistrationDataExchange(
      'user-2', 'PERSONAL_INFO', { full_name: 'Ali Khan', country: 'PK' }, 'tok-pk'
    );

    expect(result.screen).toBe('REGION_INFO');
    expect(result.data.regions.some((r) => r.id.startsWith('in_'))).toBe(false);
  });

  test('going BACK from PROFESSIONAL_INFO returns an Indian teacher to the Indian state list', async () => {
    redisService._store['reg_flow:tok-in'] = JSON.stringify({ full_name: 'Priya', country: 'IN', region: 'in_delhi' });

    const result = await handleRegistrationBack('user-1', 'PROFESSIONAL_INFO', 'tok-in');

    expect(result.screen).toBe('REGION_INFO');
    expect(result.data.regions.every((r) => r.id.startsWith('in_'))).toBe(true);
  });
});

describe('registration Flow v4 (no brand or country written into the form)', () => {
  const fs = require('fs');
  const path = require('path');
  const { handleRegistrationInit } = require('../../bot/shared/routes/registration-endpoint');
  const { regionPromptFor } = require('../../bot/shared/config/registration-data');

  test('the form itself names no brand, country or country-specific school code', () => {
    const json = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/flows/registration-flow-v4.json'), 'utf8'));
    const visible = [];
    const walk = (node) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object') {
        ['text', 'label', 'helper-text'].forEach((k) => { if (typeof node[k] === 'string') visible.push(node[k]); });
        Object.entries(node).forEach(([k, v]) => { if (k !== 'data') walk(v); });
      }
    };
    walk(json.screens);
    expect(visible.join(' | ')).not.toMatch(/Pakistan|EMIS|Rumi/);
    expect(visible).toContain('${data.welcome_title}');
    expect(visible).toContain('${data.region_prompt}');
  });

  test('INIT supplies the welcome heading with the deployment name', async () => {
    const result = await handleRegistrationInit('user-1');
    expect(result.data.welcome_title).toMatch(/^Welcome to .+!$/);
    expect(result.data.welcome_body).toEqual(expect.any(String));
  });

  test('the region screen asks in each country\'s own terms', async () => {
    const india = await handleRegistrationDataExchange('user-1', 'PERSONAL_INFO', { full_name: 'Priya', country: 'IN' }, 'tok-v4-in');
    expect(india.data.region_prompt).toMatch(/state/i);
    const pakistan = await handleRegistrationDataExchange('user-2', 'PERSONAL_INFO', { full_name: 'Ali', country: 'PK' }, 'tok-v4-pk');
    expect(pakistan.data.region_prompt).toMatch(/province/i);
    expect(regionPromptFor('KE')).toBe('Please select your region.');
  });
});
