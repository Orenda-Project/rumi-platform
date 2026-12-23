/**
 * A reflective question that no voice provider can speak still reaches the
 * teacher, as text, and the coaching session carries on.
 *
 * Seen live: a Hindi teacher's first reflective question went to ElevenLabs
 * (Soniox has no Hindi voice), which had no key (401), and then to the OpenAI
 * fallback, which had no key either. The error escaped
 * conductReflectiveConversation, the session was marked failed, and the
 * teacher never got their feedback.
 */

jest.mock('jsonrepair', () => ({ jsonrepair: (s) => s }), { virtual: true });
jest.mock('dotenv', () => ({ config: () => ({}) }), { virtual: true });
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/config/supabase', () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    single: async () => ({
      data: {
        analysis_data: { reflective_corpus: { strengths: ['clear modelling'] } },
        conversation_state: { questions: [] },
        transcript_text: 'T: Good morning, class.',
        user_id: 't-1',
      },
      error: null,
    }),
  };
  return { from: jest.fn(() => chain) };
});
jest.mock('../../bot/shared/services/gpt5-mini.service', () => ({
  _generateReflectiveQuestionV12: jest.fn().mockResolvedValue('आज की कक्षा में आपको सबसे अच्छा क्या लगा?'),
}));
jest.mock('../../bot/shared/services/whatsapp.service', () => ({
  sendMessage: jest.fn().mockResolvedValue(true),
  sendAudio: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/coaching/coaching-session.service', () => ({
  updateConversationState: jest.fn().mockResolvedValue(true),
  updateStatus: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/elevenlabs.service', () => ({
  generateSpeechForLanguage: jest.fn(),
}));
jest.mock('../../bot/shared/services/tts', () => ({
  synthesize: jest.fn().mockRejectedValue(new Error('OPENAI_API_KEY is required for the ElevenLabs OpenAI-TTS fallback.')),
}));
jest.mock('../../bot/shared/utils/language-cache', () => ({
  getUserLanguage: jest.fn().mockResolvedValue('hi'),
  setUserLanguage: jest.fn(),
  isLanguageLocked: jest.fn().mockResolvedValue(true),
}));

const ReflectiveConversation = require('../../bot/shared/services/coaching/reflective-conversation.service');
const WhatsAppService = require('../../bot/shared/services/whatsapp.service');
const CoachingSessionService = require('../../bot/shared/services/coaching/coaching-session.service');

test('every voice provider fails: the question goes as text and the session carries on', async () => {
  await expect(ReflectiveConversation.conductReflectiveConversation('cs-1', '919812345678', 1)).resolves.toBeUndefined();

  expect(WhatsAppService.sendMessage).toHaveBeenCalledWith('919812345678', 'आज की कक्षा में आपको सबसे अच्छा क्या लगा?');
  expect(WhatsAppService.sendAudio).not.toHaveBeenCalled();
  expect(CoachingSessionService.updateStatus).toHaveBeenCalledWith('cs-1', 'conducting_conversation');
});
