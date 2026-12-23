/**
 * Registration Flow Data Configuration
 *
 * Static data for the WhatsApp Flow registration form.
 * Provides {id, title} formatted arrays for WhatsApp Flow dropdown data-sources.
 *
 * Flow JSON (v3 Flow ID: 1097696882539960, legacy: 1365762335566492) references:
 *   PERSONAL_INFO: ${data.countries}, ${data.regions}
 *   PROFESSIONAL_INFO: ${data.organizations}, ${data.grades}, ${data.subjects}
 *
 * Updated: February 13, 2026
 */

// Country name mapping (ISO 3166-1 alpha-2 → display name)
const COUNTRY_NAMES = {
  PK: 'Pakistan', IN: 'India', BD: 'Bangladesh', LK: 'Sri Lanka', NP: 'Nepal',
  AF: 'Afghanistan', AE: 'UAE', SA: 'Saudi Arabia', QA: 'Qatar', KW: 'Kuwait',
  BH: 'Bahrain', OM: 'Oman', US: 'United States', GB: 'United Kingdom',
  CA: 'Canada', AU: 'Australia', DE: 'Germany', FR: 'France', IT: 'Italy',
  ES: 'Spain', NL: 'Netherlands', SE: 'Sweden', NO: 'Norway', DK: 'Denmark',
  FI: 'Finland', BE: 'Belgium', AT: 'Austria', CH: 'Switzerland', PT: 'Portugal',
  IE: 'Ireland', PL: 'Poland', CZ: 'Czech Republic', RO: 'Romania', HU: 'Hungary',
  GR: 'Greece', BG: 'Bulgaria', HR: 'Croatia', SK: 'Slovakia', SI: 'Slovenia',
  LT: 'Lithuania', LV: 'Latvia', EE: 'Estonia', TR: 'Turkey', EG: 'Egypt',
  MA: 'Morocco', TN: 'Tunisia', DZ: 'Algeria', LY: 'Libya', SD: 'Sudan',
  IQ: 'Iraq', SY: 'Syria', JO: 'Jordan', LB: 'Lebanon', PS: 'Palestine',
  YE: 'Yemen', IR: 'Iran', MY: 'Malaysia', ID: 'Indonesia', TH: 'Thailand',
  VN: 'Vietnam', PH: 'Philippines', SG: 'Singapore', MM: 'Myanmar', KH: 'Cambodia',
  LA: 'Laos', CN: 'China', JP: 'Japan', KR: 'South Korea', TW: 'Taiwan',
  HK: 'Hong Kong', MN: 'Mongolia', KZ: 'Kazakhstan', UZ: 'Uzbekistan',
  TJ: 'Tajikistan', KG: 'Kyrgyzstan', TM: 'Turkmenistan', AZ: 'Azerbaijan',
  GE: 'Georgia', AM: 'Armenia', RU: 'Russia', UA: 'Ukraine', BY: 'Belarus',
  MD: 'Moldova', RS: 'Serbia', BA: 'Bosnia & Herzegovina', ME: 'Montenegro',
  MK: 'North Macedonia', AL: 'Albania', XK: 'Kosovo', CY: 'Cyprus', MT: 'Malta',
  IS: 'Iceland', LU: 'Luxembourg', LI: 'Liechtenstein', MC: 'Monaco',
  SM: 'San Marino', AD: 'Andorra', VA: 'Vatican City', ZA: 'South Africa',
  NG: 'Nigeria', KE: 'Kenya', ET: 'Ethiopia', GH: 'Ghana', TZ: 'Tanzania',
  UG: 'Uganda', RW: 'Rwanda', SN: 'Senegal', CI: "Cote d'Ivoire", CM: 'Cameroon',
  CD: 'DR Congo', AO: 'Angola', MZ: 'Mozambique', ZW: 'Zimbabwe', MW: 'Malawi',
  ZM: 'Zambia', BW: 'Botswana', NA: 'Namibia', MG: 'Madagascar', MU: 'Mauritius',
  SC: 'Seychelles', BR: 'Brazil', MX: 'Mexico', AR: 'Argentina', CO: 'Colombia',
  CL: 'Chile', PE: 'Peru', VE: 'Venezuela', EC: 'Ecuador', BO: 'Bolivia',
  PY: 'Paraguay', UY: 'Uruguay', CR: 'Costa Rica', PA: 'Panama', GT: 'Guatemala',
  HN: 'Honduras', SV: 'El Salvador', NI: 'Nicaragua', CU: 'Cuba',
  DO: 'Dominican Republic', HT: 'Haiti', JM: 'Jamaica', TT: 'Trinidad & Tobago',
  BB: 'Barbados', BS: 'Bahamas', GY: 'Guyana', SR: 'Suriname', BZ: 'Belize',
  NZ: 'New Zealand', FJ: 'Fiji', PG: 'Papua New Guinea', WS: 'Samoa', TO: 'Tonga',
  VU: 'Vanuatu', SB: 'Solomon Islands', KI: 'Kiribati', MH: 'Marshall Islands',
  FM: 'Micronesia', PW: 'Palau', NR: 'Nauru', TV: 'Tuvalu', MV: 'Maldives',
  BN: 'Brunei', TL: 'Timor-Leste', BT: 'Bhutan',
  AG: 'Antigua & Barbuda', BJ: 'Benin', BF: 'Burkina Faso', BI: 'Burundi', CV: 'Cabo Verde', CF: 'Central African Republic', TD: 'Chad', KM: 'Comoros', CG: 'Congo', DJ: 'Djibouti', DM: 'Dominica', GQ: 'Equatorial Guinea', ER: 'Eritrea', SZ: 'Eswatini', GA: 'Gabon', GM: 'Gambia', GD: 'Grenada', GN: 'Guinea', GW: 'Guinea-Bissau', IL: 'Israel', KP: 'North Korea', LS: 'Lesotho', LR: 'Liberia', ML: 'Mali', MR: 'Mauritania', NE: 'Niger', KN: 'Saint Kitts & Nevis', LC: 'Saint Lucia', VC: 'Saint Vincent & the Grenadines', ST: 'Sao Tome & Principe', SL: 'Sierra Leone', SO: 'Somalia', SS: 'South Sudan', TG: 'Togo'
};

// Country codes in priority order: Pakistan first, then regional, then alphabetical
const COUNTRY_CODES = [
  'PK', 'IN', 'BD', 'LK', 'NP', 'AF', 'AE', 'SA', 'QA', 'KW', 'BH', 'OM',
  'US', 'GB', 'CA', 'AU', 'DE', 'FR', 'IT', 'ES', 'NL', 'SE', 'NO', 'DK',
  'FI', 'BE', 'AT', 'CH', 'PT', 'IE', 'PL', 'CZ', 'RO', 'HU', 'GR', 'BG',
  'HR', 'SK', 'SI', 'LT', 'LV', 'EE', 'TR', 'EG', 'MA', 'TN', 'DZ', 'LY',
  'SD', 'IQ', 'SY', 'JO', 'LB', 'PS', 'YE', 'IR', 'MY', 'ID', 'TH', 'VN',
  'PH', 'SG', 'MM', 'KH', 'LA', 'CN', 'JP', 'KR', 'TW', 'HK', 'MN', 'KZ',
  'UZ', 'TJ', 'KG', 'TM', 'AZ', 'GE', 'AM', 'RU', 'UA', 'BY', 'MD', 'RS',
  'BA', 'ME', 'MK', 'AL', 'XK', 'CY', 'MT', 'IS', 'LU', 'LI', 'MC', 'SM',
  'AD', 'VA', 'ZA', 'NG', 'KE', 'ET', 'GH', 'TZ', 'UG', 'RW', 'SN', 'CI',
  'CM', 'CD', 'AO', 'MZ', 'ZW', 'MW', 'ZM', 'BW', 'NA', 'MG', 'MU', 'SC',
  'BR', 'MX', 'AR', 'CO', 'CL', 'PE', 'VE', 'EC', 'BO', 'PY', 'UY', 'CR',
  'PA', 'GT', 'HN', 'SV', 'NI', 'CU', 'DO', 'HT', 'JM', 'TT', 'BB', 'BS',
  'GY', 'SR', 'BZ', 'NZ', 'FJ', 'PG', 'WS', 'TO', 'VU', 'SB', 'KI', 'MH',
  'FM', 'PW', 'NR', 'TV', 'MV', 'BN', 'TL', 'BT',
  'AG', 'BJ', 'BF', 'BI', 'CV', 'CF', 'TD', 'KM', 'CG', 'DJ', 'DM', 'GQ', 'ER', 'SZ', 'GA', 'GM', 'GD', 'GN', 'GW', 'IL', 'KP', 'LS', 'LR', 'ML', 'MR', 'NE', 'KN', 'LC', 'VC', 'ST', 'SL', 'SO', 'SS', 'TG'
];

// Pre-built dropdown arrays in WhatsApp Flow {id, title} format
// Sorted alphabetically by display name for UX

const toCountryRow = (code) => ({ id: code, title: COUNTRY_NAMES[code] || code });

/**
 * The registration form's country dropdown.
 *
 * REGISTRATION_COUNTRIES (comma-separated ISO codes, e.g. "PK,IN") narrows it
 * to those countries in the order given, so a deployment can offer only the
 * countries it serves. A "*" entry ("IN,PK,*") keeps the named countries at
 * the top and then offers every other country alphabetically. Unset, or a
 * list with no known codes, offers every country alphabetically, so a typo
 * never leaves the form with no countries.
 *
 * @param {string|undefined} registrationCountries - The REGISTRATION_COUNTRIES value
 * @returns {{id: string, title: string}[]}
 */
function buildCountriesDropdown(registrationCountries) {
  const entries = String(registrationCountries || '')
    .split(',')
    .map((code) => code.trim().toUpperCase());
  const unique = [...new Set(entries.filter((code) => COUNTRY_CODES.includes(code)))];
  const alphabetical = (codes) => codes.map(toCountryRow).sort((a, b) => a.title.localeCompare(b.title));

  if (unique.length === 0) return alphabetical(COUNTRY_CODES);
  if (!entries.includes('*')) return unique.map(toCountryRow);
  return [
    ...unique.map(toCountryRow),
    ...alphabetical(COUNTRY_CODES.filter((code) => !unique.includes(code))),
  ];
}

const COUNTRIES_DROPDOWN = buildCountriesDropdown(process.env.REGISTRATION_COUNTRIES);

const REGIONS_DROPDOWN = [
  // Pakistan
  { id: 'federal', title: 'Federal' },
  { id: 'punjab', title: 'Punjab' },
  { id: 'sindh', title: 'Sindh' },
  { id: 'kpk', title: 'KPK' },
  { id: 'balochistan', title: 'Balochistan' },
  { id: 'kashmir', title: 'Kashmir' },
  { id: 'gilgit_baltistan', title: 'Gilgit-Baltistan' },
  // India — states/UTs (ids prefixed 'in_' to avoid colliding with PK regions)
  { id: 'in_andhra_pradesh', title: 'Andhra Pradesh' },
  { id: 'in_assam', title: 'Assam' },
  { id: 'in_bihar', title: 'Bihar' },
  { id: 'in_chhattisgarh', title: 'Chhattisgarh' },
  { id: 'in_delhi', title: 'Delhi' },
  { id: 'in_gujarat', title: 'Gujarat' },
  { id: 'in_haryana', title: 'Haryana' },
  { id: 'in_himachal_pradesh', title: 'Himachal Pradesh' },
  { id: 'in_jharkhand', title: 'Jharkhand' },
  { id: 'in_karnataka', title: 'Karnataka' },
  { id: 'in_kerala', title: 'Kerala' },
  { id: 'in_madhya_pradesh', title: 'Madhya Pradesh' },
  { id: 'in_maharashtra', title: 'Maharashtra' },
  { id: 'in_odisha', title: 'Odisha' },
  { id: 'in_punjab', title: 'Punjab (India)' },
  { id: 'in_rajasthan', title: 'Rajasthan' },
  { id: 'in_tamil_nadu', title: 'Tamil Nadu' },
  { id: 'in_telangana', title: 'Telangana' },
  { id: 'in_uttar_pradesh', title: 'Uttar Pradesh' },
  { id: 'in_uttarakhand', title: 'Uttarakhand' },
  { id: 'in_west_bengal', title: 'West Bengal' },
  { id: 'in_jammu_kashmir', title: 'Jammu & Kashmir (India)' }
];

// India's rows carry the 'in_' prefix; every other row is Pakistan's.
const INDIA_REGION_PREFIX = 'in_';
const REGIONS_BY_COUNTRY = {
  PK: REGIONS_DROPDOWN.filter((r) => !r.id.startsWith(INDIA_REGION_PREFIX)),
  IN: REGIONS_DROPDOWN.filter((r) => r.id.startsWith(INDIA_REGION_PREFIX)),
};

/**
 * The state/region choices for a country, or [] when the country has none
 * (those teachers skip the REGION_INFO screen).
 *
 * @param {string|undefined} countryCode - ISO code from the registration form
 * @returns {{id: string, title: string}[]}
 */
function regionsForCountry(countryCode) {
  return REGIONS_BY_COUNTRY[String(countryCode || '').toUpperCase()] || [];
}

// What the region screen asks, in each country's own terms.
const REGION_PROMPTS = {
  PK: 'Please select your region or province.',
  IN: 'Please select your state or union territory.',
};

/**
 * The region screen's prompt for a country (registration Flow v4).
 *
 * @param {string|undefined} countryCode
 * @returns {string}
 */
function regionPromptFor(countryCode) {
  return REGION_PROMPTS[String(countryCode || '').toUpperCase()] || 'Please select your region.';
}

// The partner organisations a teacher can pick, per country. A country with no
// list gets only the international partners; REGISTRATION_ORGANIZATIONS_<CC>
// ("Name One; Name Two") adds a deployment's own partners at the top.
const ORGANIZATIONS_BY_COUNTRY = {
  PK: [
    { id: 'fde', title: 'FDE' },
    { id: 'aga_khan', title: 'Aga Khan Foundation' },
    { id: 'tcf', title: 'TCF' },
    { id: 'care', title: 'CARE Foundation' },
    { id: 'dawood', title: 'Dawood Foundation' },
    { id: 'durbeen', title: 'Durbeen' },
    { id: 'akhuwat', title: 'Akhuwat' },
    { id: 'ita', title: 'ITA' },
    { id: 'pef', title: 'PEF' },
    { id: 'steda', title: 'STEDA' },
    { id: 'eaa', title: 'EAA' },
    { id: 'idp', title: 'IDP Education' },
  ],
};
const INTERNATIONAL_ORGANIZATIONS = [
  { id: 'british_council', title: 'British Council' },
  { id: 'usaid', title: 'USAID' },
  { id: 'unicef', title: 'UNICEF' },
  { id: 'world_bank', title: 'World Bank' },
];
const ORGANIZATION_ENDINGS = [
  { id: 'none', title: 'None / Independent' },
  { id: 'other', title: 'Other' },
];
const MAX_DROPDOWN_TITLE = 30;

function slugId(title) {
  return `org_${title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`.slice(0, 60);
}

/** The deployment's own partners for a country, from REGISTRATION_ORGANIZATIONS_<CC>. */
function configuredOrganizations(code, env = process.env) {
  const raw = env[`REGISTRATION_ORGANIZATIONS_${code}`] || '';
  return raw.split(';')
    .map((name) => name.trim().slice(0, MAX_DROPDOWN_TITLE))
    .filter(Boolean)
    .map((title) => ({ id: slugId(title), title }));
}

/**
 * The organisation dropdown for a country: the deployment's partners, the
 * country's known partners, the international ones, then None and Other.
 * @param {string|undefined} countryCode
 * @param {object} [env]
 * @returns {{id:string,title:string}[]}
 */
function organizationsForCountry(countryCode, env = process.env) {
  const code = String(countryCode || '').toUpperCase();
  const all = [
    ...configuredOrganizations(code, env),
    ...(ORGANIZATIONS_BY_COUNTRY[code] || []),
    ...INTERNATIONAL_ORGANIZATIONS,
    ...ORGANIZATION_ENDINGS,
  ];
  return all.filter((org, i) => all.findIndex((o) => o.id === org.id) === i);
}

// Every organisation any country can show: the ids a stored registration may hold.
const ORGANIZATIONS_DROPDOWN = organizationsForCountry('PK', {});

const GRADES_DROPDOWN = [
  { id: 'early_years', title: 'Early Years (KG)' },
  { id: 'grade_1', title: 'Grade 1' },
  { id: 'grade_2', title: 'Grade 2' },
  { id: 'grade_3', title: 'Grade 3' },
  { id: 'grade_4', title: 'Grade 4' },
  { id: 'grade_5', title: 'Grade 5' },
  { id: 'grade_6', title: 'Grade 6' },
  { id: 'grade_7', title: 'Grade 7' },
  { id: 'grade_8', title: 'Grade 8' },
  { id: 'grade_9', title: 'Grade 9' },
  { id: 'grade_10', title: 'Grade 10' },
  { id: 'higher_secondary', title: 'Higher Secondary (11-12)' }
];

const SUBJECTS_DROPDOWN = [
  { id: 'maths', title: 'Maths' },
  { id: 'english', title: 'English' },
  { id: 'urdu', title: 'Urdu' },
  { id: 'hindi', title: 'Hindi' },
  { id: 'islamiat', title: 'Islamiat' },
  { id: 'science', title: 'Science' },
  { id: 'evs', title: 'Environmental Studies (EVS)' },
  { id: 'physics', title: 'Physics' },
  { id: 'chemistry', title: 'Chemistry' },
  { id: 'biology', title: 'Biology' },
  { id: 'social_studies', title: 'Social Studies' },
  { id: 'social_science', title: 'Social Science' },
  { id: 'computer_science', title: 'Computer Science' },
  { id: 'other', title: 'Other' }
];

// Subjects only one country's schools teach under that name. A country not
// listed sees every subject that is not tied to another country.
const SUBJECTS_ONLY_IN = {
  urdu: ['PK'],
  islamiat: ['PK'],
  social_studies: ['PK'],
  hindi: ['IN'],
  evs: ['IN'],
  social_science: ['IN'],
};
const SUBJECT_COUNTRIES = new Set(Object.values(SUBJECTS_ONLY_IN).flat());

/**
 * The subject dropdown for a country.
 * @param {string|undefined} countryCode
 * @returns {{id:string,title:string}[]}
 */
function subjectsForCountry(countryCode) {
  const code = String(countryCode || '').toUpperCase();
  const known = SUBJECT_COUNTRIES.has(code);
  return SUBJECTS_DROPDOWN.filter((s) => {
    const only = SUBJECTS_ONLY_IN[s.id];
    if (!only) return true;
    return known ? only.includes(code) : s.id === 'social_studies';
  });
}

/** The PROFESSIONAL_INFO screen's dropdowns for a teacher's country. */
function professionalInfoData(countryCode) {
  return {
    organizations: organizationsForCountry(countryCode),
    grades: GRADES_DROPDOWN,
    subjects: subjectsForCountry(countryCode),
  };
}

module.exports = {
  COUNTRY_CODES,
  COUNTRY_NAMES,
  COUNTRIES_DROPDOWN,
  REGIONS_DROPDOWN,
  buildCountriesDropdown,
  regionsForCountry,
  regionPromptFor,
  ORGANIZATIONS_DROPDOWN,
  GRADES_DROPDOWN,
  SUBJECTS_DROPDOWN,
  organizationsForCountry,
  subjectsForCountry,
  professionalInfoData
};
