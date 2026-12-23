/**
 * Did this teacher just ask for their own lesson to be coached?
 *
 * The menu's Coaching choice (and the home screen's Coaching button) writes
 * AWAITING_CLASSROOM_AUDIO onto the chat session. A recording that arrives
 * while that is fresh is the answer to "send me your recording", so the
 * coaching flow does not ask "is this classroom audio?" again. The school
 * leader audio router reads the same signal to tell self-coaching from an
 * observation.
 */

const { logToFile } = require('../../utils/logger');

// A "send me your classroom recording" is an answer for a while, not forever.
const DC_INTENT_TTL_MS = 2 * 60 * 60 * 1000;

/** Pure: a malformed or expired state is simply not intent. */
function hasDeclaredDcIntent(conversationState, now = Date.now()) {
  const cs = conversationState;
  if (!cs || typeof cs !== 'object' || Array.isArray(cs)) return false;
  if (cs.current_state !== 'AWAITING_CLASSROOM_AUDIO') return false;
  const since = Date.parse(cs.awaiting_audio_since || '');
  if (Number.isNaN(since)) return false;
  return now - since < DC_INTENT_TTL_MS;
}

/** The chat session's conversation_state, or null (never throws). */
async function chatConversationState(sessionId) {
  if (!sessionId) return null;
  try {
    const supabase = require('../../config/supabase');
    const { data } = await supabase.from('chat_sessions').select('conversation_state').eq('id', sessionId).maybeSingle();
    return (data && data.conversation_state) || null;
  } catch (err) {
    logToFile('⚠️ coaching intent: chat state lookup failed', { sessionId, error: err.message });
    return null;
  }
}

/**
 * The menu's own record: MenuService writes the state word onto the latest
 * `conversations` row of the chat session (the column the text handler reads).
 * Later rows (the recording itself, Rumi's replies) carry no state, so this
 * reads the latest row that has one. Never throws.
 */
async function menuAskedForCoaching(userId, sessionId, now = Date.now()) {
  if (!userId || !sessionId) return false;
  try {
    const supabase = require('../../config/supabase');
    const { data } = await supabase
      .from('conversations')
      .select('current_state, created_at')
      .eq('user_id', userId)
      .eq('session_id', sessionId)
      .not('current_state', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!data || data.current_state !== 'AWAITING_CLASSROOM_AUDIO') return false;
    // created_at is a timestamp without a zone, written in UTC.
    const at = String(data.created_at || '');
    const since = /(Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`;
    return hasDeclaredDcIntent({ current_state: data.current_state, awaiting_audio_since: since }, now);
  } catch (err) {
    logToFile('⚠️ coaching intent: menu state lookup failed', { sessionId, error: err.message });
    return false;
  }
}

/** True when the teacher just tapped Coaching (menu record or chat session state). */
async function askedForCoaching(sessionId, userId = null) {
  if (await menuAskedForCoaching(userId, sessionId)) return true;
  return hasDeclaredDcIntent(await chatConversationState(sessionId));
}

module.exports = { hasDeclaredDcIntent, chatConversationState, menuAskedForCoaching, askedForCoaching, DC_INTENT_TTL_MS };
