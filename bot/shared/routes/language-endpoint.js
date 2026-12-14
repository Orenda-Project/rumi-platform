/**
 * Language Flow endpoint — the language form's data.
 *
 * One screen, LANGUAGE: the teacher picks their country (a searchable list of
 * every country the deployment offers), then their language. Picking a
 * country asks this endpoint for that country's languages, listed first,
 * followed by every other language. The form completes on the phone and the
 * choice reaches FlowResponseHandler.handleLanguageFlow as an NFM reply.
 *
 * Flow token format: "<userId>:language:<timestamp>".
 */

const FlowEncryptionService = require('../services/flow-encryption.service');
const supabase = require('../config/supabase');
const { COUNTRIES_DROPDOWN } = require('../config/registration-data');
const { languageOptionsForCountry } = require('../config/language-groups');
const { isSupported } = require('../config/supported-languages');
const { logToFile } = require('../utils/logger');

const SCREEN = 'LANGUAGE';

// English copy; translated for a teacher who has already chosen a language.
const COPY = Object.freeze({
  heading: 'Choose your language',
  body: 'Pick your country, then your language. I will talk with you in it. You can change it anytime with /language.',
  country_label: 'Country',
  language_label: 'Language',
  button: 'Continue',
});
const LABEL_MAX = 30;
const TEXT_MAX = 300;

const offeredCountry = (code) => COUNTRIES_DROPDOWN.some((row) => row.id === code);

async function loadUser(userId) {
  if (!userId) return null;
  const { data, error } = await supabase
    .from('users')
    .select('id, phone_number, country, preferred_language, language_locked')
    .eq('id', userId)
    .maybeSingle();
  if (error) {
    logToFile('⚠️ Language flow: user lookup failed', { userId, error: error.message });
    return null;
  }
  return data || null;
}

/** The form's copy in the teacher's chosen language (English otherwise). */
async function copyFor(user) {
  if (!user?.phone_number) return { ...COPY };
  try {
    const { translateLabelsFor } = require('../services/messaging/outbound-language-guard');
    const [heading, country_label, language_label, button] = await translateLabelsFor(
      user.phone_number,
      [COPY.heading, COPY.country_label, COPY.language_label, COPY.button],
      LABEL_MAX,
    );
    const [body] = await translateLabelsFor(user.phone_number, [COPY.body], TEXT_MAX);
    return { heading, body, country_label, language_label, button };
  } catch (error) {
    logToFile('⚠️ Language flow: copy translation failed, using English', { error: error.message });
    return { ...COPY };
  }
}

/**
 * The LANGUAGE screen's data for a country. A language already chosen stays
 * selected when it is offered; init values are left out when there is
 * nothing to pre-select.
 */
function screenData({ country, language, copy }) {
  const languages = languageOptionsForCountry(country);
  const data = { ...copy, countries: COUNTRIES_DROPDOWN, languages };
  if (country && offeredCountry(country)) data.init_country = country;
  if (language && languages.some((row) => row.id === language)) data.init_language = language;
  return data;
}

async function handleInit(userId) {
  const user = await loadUser(userId);
  const country = user?.country ? String(user.country).toUpperCase() : '';
  const language = user?.language_locked && isSupported(user.preferred_language) ? user.preferred_language : '';
  return { screen: SCREEN, data: screenData({ country, language, copy: await copyFor(user) }) };
}

async function handleCountryChange(userId, payload = {}) {
  const user = await loadUser(userId);
  const country = String(payload.country || '').toUpperCase();
  const language = isSupported(payload.language) ? payload.language : '';
  return { screen: SCREEN, data: screenData({ country, language, copy: await copyFor(user) }) };
}

/**
 * Handle a decrypted language-flow request.
 *
 * @param {{ action: string, flow_token?: string, screen?: string, data?: object }} request
 * @returns {Promise<object>} the response to encrypt
 */
async function handleLanguageRequest(request) {
  const { action, flow_token: flowToken, data } = request || {};
  if (action === 'ping') return FlowEncryptionService.handlePing();

  const userId = String(flowToken || '').split(':')[0];
  if (action === 'INIT' || action === 'init') return handleInit(userId);
  if (action === 'data_exchange') return handleCountryChange(userId, data);
  if (action === 'BACK') return handleInit(userId);

  logToFile('⚠️ Language flow: unknown action', { action });
  return FlowEncryptionService.createErrorResponse('Unknown action');
}

module.exports = { handleLanguageRequest, screenData, COPY };
