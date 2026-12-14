/**
 * Language choice — what happens when a teacher picks a language, from the
 * WhatsApp list (a lang_* row) or from the language form (a Flow).
 *
 * A specific language is saved and locked, confirmed in that language, and,
 * if /register was waiting on this choice, the registration form opens next.
 * "auto" unlocks the language where the deployment allows auto-detection.
 */

const { setUserLanguage, setLanguageLock } = require('../utils/language-cache');
const { isAutoDetectEnabled } = require('../config/language-policy');
const { getUserLanguageRegion } = require('../utils/region');
const { logToFile } = require('../utils/logger');

// Lazy: these pull in large service graphs.
const messaging = () => require('./whatsapp.service');
const registerGate = () => require('./register-language-gate.service');
const outboundLanguage = () => require('./messaging/outbound-language-guard');

const UPDATE_FAILED = 'Sorry, there was an error updating your language preference. Please try again.';

// Confirmations in the newly chosen language. Pakistani languages use
// Perso-Arabic/Shahmukhi scripts, not Gurmukhi/Devanagari.
const CONFIRMATIONS = {
  en: '✅ Language set to English. I will now respond in English.',
  ur: '✅ زبان اردو میں تبدیل ہو گئی۔ اب میں اردو میں جواب دوں گا۔',
  ar: '✅ تم تغيير اللغة إلى العربية. سأرد الآن بالعربية.',
  es: '✅ Idioma cambiado a español. Ahora responderé en español.',
  'pa-PK': '✅ زبان پنجابی تے سیٹ ہو گئی۔ ہن میں پنجابی وچ جواب دیاں گا۔',
  'sd-PK': '✅ ٻولي سنڌي تي سيٽ ٿي وئي۔ هاڻي مان سنڌي ۾ جواب ڏيندس۔',
  'ps-PK': '✅ ژبه پښتو ته ټاکل شوه۔ اوس به زه په پښتو ځواب ورکوم۔',
  'bal-PK': '✅ زبان بلوچی ءَ سیٹ بوت۔ انچو من بلوچی ءَ جواب دیان۔',
  'ta-LK': '✅ மொழி தமிழ் என்று அமைக்கப்பட்டது. இனி நான் தமிழில் பதிலளிப்பேன்.',
  hi: '✅ भाषा हिंदी पर सेट हो गई। अब मैं हिंदी में जवाब दूँगा।',
  bn: '✅ ভাষা বাংলায় সেট হয়েছে। এখন আমি বাংলায় উত্তর দেব।',
  mr: '✅ भाषा मराठीवर सेट झाली. आता मी मराठीत उत्तर देईन.',
  te: '✅ భాష తెలుగుకు సెట్ అయ్యింది. ఇప్పుడు నేను తెలుగులో సమాధానం ఇస్తాను.',
  'ta-IN': '✅ மொழி தமிழ் என அமைக்கப்பட்டது. இனி நான் தமிழில் பதிலளிப்பேன்.',
  kn: '✅ ಭಾಷೆ ಕನ್ನಡಕ್ಕೆ ಸೆಟ್ ಆಗಿದೆ. ಇನ್ನು ನಾನು ಕನ್ನಡದಲ್ಲಿ ಉತ್ತರಿಸುತ್ತೇನೆ.',
  fr: '✅ Langue définie : français. Je vais maintenant répondre en français.',
  'pt-BR': '✅ Idioma definido: português. Agora vou responder em português.',
};

/** @returns {string} the confirmation for a newly chosen language */
function confirmationFor(languageCode) {
  return CONFIRMATIONS[languageCode] || `✅ Language set to ${languageCode}.`;
}

async function chooseAutoDetect(user, from) {
  if (!isAutoDetectEnabled()) {
    // A tap on an old list's Auto-detect row after the deployment switched
    // detection off: ask for a real choice instead.
    await messaging().sendLanguageSelectionList(from, user.preferred_language || 'en', getUserLanguageRegion(user));
    return false;
  }
  if (!(await setLanguageLock(user.id, false))) {
    logToFile('❌ Failed to update language preference', { userId: user.id });
    await messaging().sendMessage(from, UPDATE_FAILED);
    return false;
  }
  const confirm = user.preferred_language === 'ur'
    ? '✅ آٹو ڈیٹیکٹ فعال ہو گیا۔ اب میں خودکار طور پر آپ کی زبان پہچانوں گا۔'
    : '✅ Auto-detect enabled. I will now automatically detect your language.';
  await messaging().sendMessage(from, confirm);
  logToFile('✅ Language set to auto-detect', { userId: user.id });
  await registerGate().continueIfPending(user, from, user.preferred_language || 'en');
  return true;
}

/**
 * Apply a teacher's language choice.
 *
 * @param {{ id: string, preferred_language?: string, country?: string }} user
 * @param {string} from - The teacher's channel identifier
 * @param {string} languageCode - A supported code, or 'auto'
 * @returns {Promise<boolean>} whether the choice was saved
 */
async function applyLanguageChoice(user, from, languageCode) {
  if (!user?.id) return false;
  if (languageCode === 'auto') return chooseAutoDetect(user, from);

  if (!(await setUserLanguage(user.id, languageCode, true))) {
    logToFile('❌ Failed to update language preference', { userId: user.id, languageCode });
    await messaging().sendMessage(from, UPDATE_FAILED);
    return false;
  }

  await messaging().sendMessage(from, confirmationFor(languageCode));
  logToFile('✅ Language preference updated', { userId: user.id, languageCode, locked: true });
  outboundLanguage().forget(from); // the language guard uses the new language from the next send

  // If this choice answers /register's language question, open the form now.
  await registerGate().continueIfPending(user, from, languageCode);
  return true;
}

module.exports = { applyLanguageChoice, confirmationFor, CONFIRMATIONS };
