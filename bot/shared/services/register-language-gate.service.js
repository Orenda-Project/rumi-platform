/**
 * Register Language Gate — /register asks for the teacher's language first.
 *
 * A teacher who has not chosen a language gets the language list; their tap
 * (handled with the other lang_* list replies in whatsapp-bot.js) then opens
 * the registration form in that language. A teacher whose language is already
 * locked goes straight to the form. The waiting state lives in Redis, so it
 * survives a restart and expires if the teacher never answers.
 */

const redisService = require('./cache/railway-redis.service');
const { getUserLanguageRegion } = require('../utils/region');
const { logToFile } = require('../utils/logger');

const PENDING_TTL_SECONDS = 30 * 60;
const pendingKey = (userId) => `register:awaiting_language:${userId}`;

// Lazy: both pull in large service graphs that already depend on this layer.
const messaging = () => require('./whatsapp.service');
const registration = () => require('./feature-registration.service');

/**
 * Open the registration form (the WhatsApp Flow where configured, otherwise
 * the channel's name question), worded as the answer to the teacher's request.
 */
async function openForm(userId, from, language) {
  await registration().sendNameQuestion(userId, from, language, 'text', { variant: 'requested' });
}

/**
 * Start registration for an unregistered teacher who typed /register.
 *
 * @param {{ id: string, language_locked?: boolean, preferred_language?: string, country?: string }} user
 * @param {string} from - The teacher's channel identifier
 * @param {string} responseLanguage - The language to word the prompt in
 */
async function startRegister(user, from, responseLanguage) {
  if (user.language_locked === true) {
    logToFile('📝 /register: language already chosen, opening the form', { userId: user.id });
    await openForm(user.id, from, user.preferred_language || responseLanguage);
    return;
  }

  await redisService.set(pendingKey(user.id), 'true', PENDING_TTL_SECONDS);
  logToFile('📝 /register: asking for the language first', { userId: user.id });
  await messaging().sendLanguageSelectionList(from, responseLanguage, getUserLanguageRegion(user));
}

/** @returns {Promise<boolean>} whether a registration is waiting on this teacher's language choice */
async function isPending(userId) {
  return Boolean(await redisService.get(pendingKey(userId)));
}

/**
 * Called after a teacher picks a language. If a /register was waiting on that
 * choice, open the registration form in the chosen language.
 *
 * @returns {Promise<boolean>} true when the form was opened
 */
async function continueIfPending(user, from, languageCode) {
  if (!user?.id || !(await isPending(user.id))) return false;

  await redisService.delete(pendingKey(user.id));
  logToFile('📝 /register: language chosen, opening the form', { userId: user.id, languageCode });
  await openForm(user.id, from, languageCode);
  return true;
}

module.exports = { startRegister, continueIfPending, isPending };
