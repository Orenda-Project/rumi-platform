/**
 * Demo reset — lets a listed tester run the first-time experience again.
 *
 * /reset from a number in DEMO_RESET_NUMBERS (comma-separated phone numbers or
 * channel identifiers) clears what makes Rumi treat them as a returning
 * teacher: name, registration, chosen language, country and region, plus the
 * onboarding and language caches. Their lesson plans and history are kept.
 * Anyone not on the list gets /reset handled as an ordinary message.
 */

const supabase = require('../config/supabase');
const redisService = require('./cache/railway-redis.service');
const { clearUserLanguageCache } = require('../utils/language-cache');
const { logToFile } = require('../utils/logger');

const digitsOnly = (value) => String(value || '').replace(/\D/g, '');

/** @returns {string[]} the identifiers allowed to reset, as written in DEMO_RESET_NUMBERS */
function allowedIdentifiers(env = process.env) {
  return String(env.DEMO_RESET_NUMBERS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * @param {string} from - The sender's identifier (a phone number, or "<prefix>:<id>")
 * @returns {boolean} whether this sender may use /reset
 */
function isAllowed(from, env = process.env) {
  const sender = String(from || '').trim();
  if (!sender) return false;
  return allowedIdentifiers(env).some((entry) => (
    entry.includes(':') ? entry === sender : digitsOnly(entry) !== '' && digitsOnly(entry) === digitsOnly(sender)
  ));
}

/**
 * Reset a tester to a brand-new teacher and tell them how to start again.
 *
 * @param {{ id: string }} user
 * @param {string} from
 */
async function reset(user, from) {
  // eslint-disable-next-line global-require -- lazy: keeps the messaging graph off this module's load path
  const WhatsAppService = require('./whatsapp.service');
  if (!user?.id) {
    await WhatsAppService.sendMessage(from, 'Nothing to reset yet: say Hi to start.');
    return false;
  }

  const { error } = await supabase
    .from('users')
    .update({
      first_name: null,
      last_name: null,
      registration_completed: false,
      registration_completed_at: null,
      registration_pending_name: false,
      preferred_language: 'en',
      language_locked: false,
      country: null,
      region: null,
    })
    .eq('id', user.id);
  if (error) {
    logToFile('❌ Demo reset failed', { userId: user.id, error: error.message });
    await WhatsAppService.sendMessage(from, 'Sorry, the reset did not work. Please try again.');
    return false;
  }

  await Promise.all([
    redisService.delete(`onboarding:first_contact_offered:${user.id}`),
    redisService.delete(`register:awaiting_language:${user.id}`),
    clearUserLanguageCache(user.id),
  ].map((p) => Promise.resolve(p).catch(() => null)));
  require('./messaging/outbound-language-guard').forget(from);

  logToFile('🔄 Demo reset', { userId: user.id });
  await WhatsAppService.sendMessage(from, '🔄 Reset done. You are a brand-new teacher again: say Hi to start the first-time experience.');
  return true;
}

module.exports = { isAllowed, reset, allowedIdentifiers };
