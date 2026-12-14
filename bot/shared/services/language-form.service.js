/**
 * Language form — opens the language Flow (country, then language) in place
 * of the WhatsApp language list when LANGUAGE_FLOW_ID is set. The list caps
 * at 10 languages; the form offers every country and every language.
 *
 * Returns false whenever the form can't be sent (not configured, teacher
 * unknown, send failed), so the caller falls back to the list.
 */

const supabase = require('../config/supabase');
const { logToFile } = require('../utils/logger');

async function userIdFor(to) {
  const { data, error } = await supabase
    .from('users')
    .select('id')
    .eq('phone_number', to)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data?.id || null;
}

/**
 * @param {string} to - The teacher's phone number
 * @param {(flowData: object) => Promise<boolean>} sendFlow - The channel's Flow sender
 * @param {string} [flowId] - The language Flow's id (LANGUAGE_FLOW_ID)
 * @returns {Promise<boolean>} true when the form was sent
 */
async function sendLanguageForm(to, sendFlow, flowId = process.env.LANGUAGE_FLOW_ID) {
  if (!flowId || !to) return false;
  try {
    const userId = await userIdFor(to);
    if (!userId) return false;
    const sent = await sendFlow({
      flowId,
      flowToken: `${userId}:language:${Date.now()}`,
      header: 'Choose your language',
      body: 'Pick your country, then your language. I will talk with you in it.',
      footer: 'Change it anytime with /language',
      buttonText: 'Choose language',
    });
    if (sent) logToFile('🌐 Language form sent', { userId });
    return Boolean(sent);
  } catch (error) {
    logToFile('⚠️ Language form failed, using the language list', { error: error.message });
    return false;
  }
}

module.exports = { sendLanguageForm };
