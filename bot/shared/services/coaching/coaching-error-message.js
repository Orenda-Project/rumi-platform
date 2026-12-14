/**
 * The text of a coaching pipeline failure in the teacher's own language.
 *
 * The analysis, transcription and report error handlers each sent one
 * Urdu-then-English text to every teacher. They now look up the teacher's
 * language from the coaching session and pick the catalogue message
 * (config/coaching-messages.js): Urdu as written, English otherwise, which
 * the outbound language guard translates for a teacher who chose another
 * language. A failed lookup falls back to English, never to silence.
 */

const supabase = require('../../config/supabase');
const { getUserLanguage } = require('../../utils/language-cache');
const { getCoachingMessage } = require('../../config/coaching-messages');
const { logToFile } = require('../../utils/logger');

/**
 * @param {string} key - A coaching-messages failure key (analysis_failed, transcription_failed, ...)
 * @param {string} coachingSessionId - The session that failed
 * @returns {Promise<string>}
 */
async function coachingErrorMessage(key, coachingSessionId) {
  let language = 'en';
  try {
    const { data } = await supabase
      .from('coaching_sessions')
      .select('user_id')
      .eq('id', coachingSessionId)
      .single();
    if (data?.user_id) language = await getUserLanguage(data.user_id);
  } catch (error) {
    logToFile('⚠️ Coaching error message: teacher language unknown, using English', { coachingSessionId, error: error.message });
  }
  return getCoachingMessage(key, language || 'en');
}

module.exports = { coachingErrorMessage };
