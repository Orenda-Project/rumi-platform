/**
 * Onboarding copy shared by onboarding.service.js and menu.service.js (kept
 * apart so neither has to require the other). English is the base, translated
 * on the way out by the outbound language guard; Urdu keeps its own text
 * because it predates the guard, which only translates for a teacher who
 * chose their language.
 */

const { classroomAudioThresholdSeconds } = require('../config/coaching-audio');

/**
 * The coaching instructions, with the deployment's real minimum length.
 * Urdu is kept as written (it predates the language guard, which only
 * translates for a teacher who chose their language); every other language
 * comes from the English through the guard.
 */
function coachingInstructions(language = 'en') {
  const minutes = Math.round(classroomAudioThresholdSeconds() / 60);
  if (language === 'ur') {
    return '🎧 *کلاس روم کوچنگ*\n\n'
      + `اپنی کلاس کی کم از کم ${minutes} منٹ کی ریکارڈنگ یہاں بھیجیں، وائس نوٹ یا آڈیو فائل کی صورت میں۔\n\n`
      + 'میں سن کر آپ کی تدریس پر ذاتی فیڈبیک بھیجوں گی، عام طور پر 10 منٹ کے اندر ⏱';
  }
  return '🎧 *Classroom coaching*\n\n'
    + `Record your class for at least ${minutes} minute${minutes === 1 ? '' : 's'} and send it here, as a voice note or an audio file.\n\n`
    + "I'll listen and send you personal feedback on your teaching, usually within 10 minutes ⏱";
}

/** The lesson-plan topic question (Urdu kept as written, see coachingInstructions). */
function lessonPlanPrompt(language = 'en') {
  if (language === 'ur') {
    return '📝 *لیسن پلان*\n\n'
      + 'مضمون، موضوع اور جماعت بتائیں۔ مثال کے طور پر: _کسور، جماعت 4_\n\n'
      + 'آپ کا پلان تقریباً 2 منٹ میں آ جائے گا ⏱';
  }
  return '📝 *Lesson plan*\n\n'
    + 'Tell me the subject, topic and grade. For example: _Fractions, grade 4_\n\n'
    + 'Your plan arrives in about 2 minutes ⏱';
}

module.exports = { coachingInstructions, lessonPlanPrompt };
