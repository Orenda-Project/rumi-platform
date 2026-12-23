/**
 * Onboarding — the first-time experience on WhatsApp.
 *
 *   1. First contact: a new teacher's first short message ("Hi") gets a warm
 *      welcome and the setup starts at once: language first, then the
 *      registration form (RegisterLanguageGate).
 *   2. Registration done: a celebration in the teacher's chosen language and a
 *      home screen of three buttons (lesson plan, coaching, more).
 *   3. After a finished feature: the same home buttons as "what next?".
 *
 * Every string here is written once, in English; the outbound language guard
 * (messaging/outbound-language-guard.js) translates it into the teacher's
 * chosen language on the way out, so no language or country is hardcoded.
 * Button labels are translated through the guard too (labelsFor).
 *
 * RUMI_FEATURE_FIRST_CONTACT_ONBOARDING=off keeps the old first contact (an
 * answer, with registration after the first finished feature).
 */

const redisService = require('./cache/railway-redis.service');
const overrides = require('../config/feature-overrides');
const { botName } = require('../config/branding');
const { coachingInstructions, lessonPlanPrompt } = require('./onboarding-copy');
const { driverForIdentifier } = require('./messaging/channel-registry');
const { logToFile } = require('../utils/logger');

const FIRST_CONTACT_FEATURE_ID = 'first_contact_onboarding';
const OFFERED_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_GREETING_WORDS = 4;
const offeredKey = (userId) => `onboarding:first_contact_offered:${userId}`;

const HOME_BUTTONS = {
  lessonPlan: 'home_lesson_plan',
  coaching: 'home_coaching',
  more: 'home_more',
};

// Short, universal classroom tips shown while a lesson plan is being made.
const WAITING_TIPS = [
  'Leave room for flexibility: the best lessons adapt to the class in front of you.',
  'Start with a question your students can answer from their own lives.',
  'Plan one moment where every student talks, not just the confident few.',
  'End with a two-minute check: ask students to explain the idea in their own words.',
  'Use something students can touch or see; it makes abstract ideas stick.',
];

// Lazy: these pull in large service graphs.
const messaging = () => require('./whatsapp.service');
const languageGate = () => require('./register-language-gate.service');
const outboundLanguage = () => require('./messaging/outbound-language-guard');

/**
 * Whether a message is the kind of opener that should start onboarding:
 * a short greeting-like message, not a command or a real question.
 */
function isOpener(messageBody) {
  const text = String(messageBody || '').trim();
  if (!text || text.startsWith('/')) return false;
  return text.split(/\s+/).length <= MAX_GREETING_WORDS && !text.includes('?');
}

/**
 * First contact: start onboarding for a new, unregistered WhatsApp teacher who
 * opens with a short message. Offered once a week at most; a teacher who
 * ignores it and asks something is answered normally.
 *
 * @returns {Promise<boolean>} true when onboarding was started (stop handling the message)
 */
async function maybeStartFirstContact(user, from, messageBody, language = 'en') {
  try {
    if (!overrides.isEnabled(FIRST_CONTACT_FEATURE_ID)) return false;
    if (!user?.id || user.first_name || user.registration_completed) return false;
    // WhatsApp-family only: Matrix has its own first-contact offer.
    if (driverForIdentifier(from)) return false;
    if (!isOpener(messageBody)) return false;
    if (await redisService.get(offeredKey(user.id))) return false;

    await redisService.set(offeredKey(user.id), 'true', OFFERED_TTL_SECONDS);
    logToFile('👋 Onboarding: first contact', { userId: user.id });

    await messaging().sendMessage(from,
      `👋 Welcome to ${botName}! 💜\n\n`
      + "I'm your teaching companion: lesson plans, classroom coaching and more, in your own language.\n\n"
      + "Let's set you up. It takes about a minute ⏱");
    await languageGate().startRegister(user, from, language);
    return true;
  } catch (error) {
    logToFile('⚠️ Onboarding: first contact failed, answering normally', { userId: user?.id, error: error.message });
    return false;
  }
}

/** Button labels in the recipient's language (WhatsApp caps a label at 20 characters). */
async function labelsFor(to, labels) {
  try {
    return await outboundLanguage().translateLabelsFor(to, labels);
  } catch (_) {
    return labels;
  }
}

/**
 * The home screen: three buttons that open the main features.
 *
 * @param {string} from - Recipient identifier
 * @param {{ name?: string, celebrate?: boolean, next?: boolean }} [options]
 *   celebrate: just registered; next: just finished a feature
 */
async function sendHome(from, { name = null, celebrate = false, next = false } = {}) {
  const greeting = name ? `, ${name}` : '';
  let body;
  if (celebrate) {
    body = `🎉 You're all set${greeting}! Your teaching just got a boost ✨\n\nWhat shall we do first?`;
  } else if (next) {
    body = '🎯 Tip: when you teach this lesson, record your class and send it here for personal feedback.\n\nWhat would you like to do next?';
  } else {
    body = `Hi${greeting}! What shall we work on today?`;
  }
  body += '\n\n💡 Type *menu* anytime to see everything I can do.';

  const [lessonPlan, coaching, more] = await labelsFor(from, [
    next ? '📝 Another plan' : '📝 Lesson plan',
    '🎧 Coaching',
    next ? '🏠 Menu' : '✨ More',
  ]);

  return messaging().sendInteractiveButtons(from, {
    body,
    buttons: [
      { id: HOME_BUTTONS.lessonPlan, title: lessonPlan },
      { id: HOME_BUTTONS.coaching, title: coaching },
      { id: HOME_BUTTONS.more, title: more },
    ],
  });
}

/** One short classroom tip for the wait while a plan is made. */
function waitingTip(random = Math.random) {
  return WAITING_TIPS[Math.floor(random() * WAITING_TIPS.length) % WAITING_TIPS.length];
}

/**
 * A tap on a home button.
 *
 * @returns {Promise<boolean>} true when the id was a home button and was handled
 */
async function handleHomeButton(user, from, buttonId) {
  if (!Object.values(HOME_BUTTONS).includes(buttonId) || !user?.id) return false;
  // eslint-disable-next-line global-require -- lazy: menu.service pulls in the feature services
  const MenuService = require('./menu.service');
  const { getOrCreateSession } = require('../database/bot-helpers');
  const sessionId = await getOrCreateSession(user.id);
  const language = user.preferred_language || 'en';

  logToFile('🏠 Home button', { userId: user.id, buttonId });
  if (buttonId === HOME_BUTTONS.lessonPlan) {
    await MenuService.startLessonPlan(user.id, sessionId, from, language);
  } else if (buttonId === HOME_BUTTONS.coaching) {
    await MenuService.startCoaching(user.id, sessionId, from, language);
  } else {
    await MenuService.sendMenu(from, user.id, sessionId, language);
  }
  return true;
}

module.exports = {
  maybeStartFirstContact,
  sendHome,
  handleHomeButton,
  coachingInstructions,
  lessonPlanPrompt,
  waitingTip,
  isOpener,
  HOME_BUTTONS,
  FIRST_CONTACT_FEATURE_ID,
};
