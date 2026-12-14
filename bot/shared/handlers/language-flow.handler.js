/**
 * Language form completion — the teacher submitted the language Flow
 * (country, then language). The language is applied exactly like a tap on
 * the WhatsApp language list; the country is saved when the teacher has none
 * yet, so the registration form opens with it already selected.
 */

const supabase = require('../config/supabase');
const { isSupported } = require('../config/supported-languages');
const { COUNTRY_CODES } = require('../config/registration-data');
const { logToFile } = require('../utils/logger');

function parseResponse(message) {
  try {
    return JSON.parse(message?.interactive?.nfm_reply?.response_json || '{}');
  } catch (error) {
    logToFile('⚠️ Language flow: response_json parse failed', { error: error.message });
    return {};
  }
}

async function loadUser(userId) {
  const { data, error } = await supabase
    .from('users')
    .select('id, preferred_language, language_locked, country')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

async function saveCountryIfMissing(user, country) {
  if (user.country || !COUNTRY_CODES.includes(country)) return user;
  const { error } = await supabase.from('users').update({ country }).eq('id', user.id);
  if (error) {
    logToFile('⚠️ Language flow: could not save the country', { userId: user.id, error: error.message });
    return user;
  }
  return { ...user, country };
}

/**
 * @param {object} message - The WhatsApp message carrying interactive.nfm_reply
 * @param {string} phoneNumber - The teacher's channel identifier
 * @param {string} userId - The teacher's user id
 * @returns {Promise<boolean>} whether the choice was applied
 */
async function handleLanguageFlow(message, phoneNumber, userId) {
  const { country: rawCountry, language } = parseResponse(message);
  const country = String(rawCountry || '').toUpperCase();
  logToFile('🌐 Language form submitted', { userId, country, language });

  if (!isSupported(language)) {
    logToFile('⚠️ Language flow: unsupported language', { userId, language });
    return false;
  }

  const user = await loadUser(userId);
  if (!user) {
    logToFile('⚠️ Language flow: user not found', { userId });
    return false;
  }

  const withCountry = await saveCountryIfMissing(user, country);
  const { applyLanguageChoice } = require('../services/language-choice.service');
  return applyLanguageChoice(withCountry, phoneNumber, language);
}

module.exports = { handleLanguageFlow };
