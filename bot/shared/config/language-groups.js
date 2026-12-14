/**
 * Language groups — which languages belong to which country.
 *
 * The language form asks for the teacher's country first, then lists that
 * country's languages at the top ("Pakistan: Urdu, Punjabi, Sindhi...") and
 * every other supported language after them, so no teacher is ever stuck.
 * A country with no entry here gets English first, then everything else.
 *
 * Codes must exist in supported-languages.js; unknown codes are skipped.
 */

const { LANGUAGES, SUPPORTED_LANGUAGES, isSupported } = require('./supported-languages');

const SPANISH = ['es', 'en'];
const ARABIC = ['ar', 'en'];
const ARABIC_FRENCH = ['ar', 'fr', 'en'];
const FRENCH = ['fr', 'en'];
const PORTUGUESE = ['pt-BR', 'en'];

const spread = (codes, languages) => Object.fromEntries(codes.map((code) => [code, languages]));

// ISO 3166-1 alpha-2 → that country's languages, most used first.
const COUNTRY_LANGUAGES = Object.freeze({
  PK: ['ur', 'en', 'pa-PK', 'sd-PK', 'ps-PK', 'bal-PK'],
  IN: ['hi', 'en', 'bn', 'mr', 'te', 'ta-IN', 'kn'],
  LK: ['ta-LK', 'en'],
  BR: PORTUGUESE,
  ...spread(['PT', 'AO', 'MZ', 'CV', 'GW', 'ST'], PORTUGUESE),
  ...spread([
    'ES', 'MX', 'AR', 'CO', 'CL', 'PE', 'VE', 'EC', 'BO', 'PY', 'UY', 'CR', 'PA',
    'GT', 'HN', 'SV', 'NI', 'CU', 'DO', 'GQ',
  ], SPANISH),
  ...spread([
    'AE', 'SA', 'QA', 'KW', 'BH', 'OM', 'EG', 'LY', 'SD', 'IQ', 'SY', 'JO', 'PS',
    'YE', 'SO', 'KM',
  ], ARABIC),
  ...spread(['MA', 'DZ', 'TN', 'LB', 'MR', 'DJ', 'TD'], ARABIC_FRENCH),
  ...spread([
    'FR', 'BE', 'CH', 'LU', 'MC', 'SN', 'CI', 'CM', 'CD', 'CG', 'GA', 'CF', 'ML',
    'NE', 'BF', 'BJ', 'TG', 'GN', 'BI', 'MG', 'HT',
  ], FRENCH),
  CA: ['en', 'fr'],
});

/**
 * The languages offered for a country: its own first, then every other
 * supported language in the canonical order.
 *
 * @param {string} countryCode - ISO 3166-1 alpha-2 code (any case)
 * @returns {{ own: string[], others: string[] }}
 */
function languagesForCountry(countryCode) {
  const key = String(countryCode || '').trim().toUpperCase();
  const own = (COUNTRY_LANGUAGES[key] || ['en']).filter(isSupported);
  const others = SUPPORTED_LANGUAGES.filter((code) => !own.includes(code));
  return { own, others };
}

const DESCRIPTION_MAX = 300; // WhatsApp Flow dropdown option description limit
const TITLE_MAX = 30; // WhatsApp Flow dropdown option title limit

/**
 * Dropdown rows for the language form: the country's languages, then the
 * rest marked "other language".
 *
 * @param {string} countryCode
 * @returns {{ id: string, title: string, description: string }[]}
 */
function languageOptionsForCountry(countryCode) {
  const { own, others } = languagesForCountry(countryCode);
  const row = (code, isOwn) => ({
    id: code,
    title: LANGUAGES[code].native.slice(0, TITLE_MAX),
    description: (isOwn ? LANGUAGES[code].english : `${LANGUAGES[code].english} · other language`).slice(0, DESCRIPTION_MAX),
  });
  return [...own.map((code) => row(code, true)), ...others.map((code) => row(code, false))];
}

module.exports = { COUNTRY_LANGUAGES, languagesForCountry, languageOptionsForCountry };
