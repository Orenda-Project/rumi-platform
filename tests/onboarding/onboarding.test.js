/**
 * The first-time experience on WhatsApp (onboarding.service.js).
 *
 * - A new teacher's opener ("Hi") gets a welcome and the setup at once:
 *   language list, then the registration form. Once a week at most, never for
 *   a registered teacher, a real question, a command, or another channel.
 * - Registration done → a celebration and three home buttons; a finished
 *   lesson plan → the same buttons as "what next".
 * - Home buttons open lesson plans, coaching, or the full menu.
 * - Copy is English at the source (the language guard translates it) and the
 *   coaching instructions state the deployment's real minimum length.
 */

const mockRedis = new Map();
jest.mock('../../bot/shared/services/cache/railway-redis.service', () => ({
  get: jest.fn(async (k) => (mockRedis.has(k) ? mockRedis.get(k) : null)),
  set: jest.fn(async (k, v) => { mockRedis.set(k, v); return true; }),
  delete: jest.fn(async (k) => { mockRedis.delete(k); return true; }),
}));
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/services/whatsapp.service', () => ({
  sendMessage: jest.fn().mockResolvedValue(true),
  sendInteractiveButtons: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/register-language-gate.service', () => ({
  startRegister: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../bot/shared/services/messaging/outbound-language-guard', () => ({
  translateLabelsFor: jest.fn(async (to, labels) => labels),
}));
jest.mock('../../bot/shared/services/menu.service', () => ({
  startLessonPlan: jest.fn().mockResolvedValue(undefined),
  startCoaching: jest.fn().mockResolvedValue(undefined),
  sendMenu: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../bot/shared/database/bot-helpers', () => ({
  getOrCreateSession: jest.fn().mockResolvedValue('sess-1'),
}));

const overrides = require('../../bot/shared/config/feature-overrides');
const Onboarding = require('../../bot/shared/services/onboarding.service');
const WhatsAppService = require('../../bot/shared/services/whatsapp.service');
const RegisterLanguageGate = require('../../bot/shared/services/register-language-gate.service');
const Guard = require('../../bot/shared/services/messaging/outbound-language-guard');
const MenuService = require('../../bot/shared/services/menu.service');

const FROM = '919812345678';
const NEW_TEACHER = { id: 'u1', first_name: null, registration_completed: false };

beforeEach(() => {
  jest.clearAllMocks();
  mockRedis.clear();
  overrides.load({});
  delete process.env.COACHING_MIN_AUDIO_SECONDS;
});

describe('first contact', () => {
  test('a new teacher saying "Hi" gets a welcome and the setup starts: language first', async () => {
    const started = await Onboarding.maybeStartFirstContact(NEW_TEACHER, FROM, 'Hi', 'en');

    expect(started).toBe(true);
    expect(WhatsAppService.sendMessage.mock.calls[0][1]).toMatch(/Welcome to .+!/);
    expect(WhatsAppService.sendMessage.mock.calls[0][1]).toMatch(/about a minute/);
    expect(RegisterLanguageGate.startRegister).toHaveBeenCalledWith(NEW_TEACHER, FROM, 'en');
  });

  test('it is offered once: a second "Hi" is answered normally', async () => {
    await Onboarding.maybeStartFirstContact(NEW_TEACHER, FROM, 'Hi', 'en');
    jest.clearAllMocks();

    expect(await Onboarding.maybeStartFirstContact(NEW_TEACHER, FROM, 'hello', 'en')).toBe(false);
    expect(RegisterLanguageGate.startRegister).not.toHaveBeenCalled();
  });

  test.each([
    ['a registered teacher', { id: 'u2', first_name: 'Priya', registration_completed: true }, FROM, 'Hi'],
    ['a real question', NEW_TEACHER, FROM, 'How do I keep a noisy class focused during group work?'],
    ['a short question', NEW_TEACHER, FROM, 'what can you do?'],
    ['a command', NEW_TEACHER, FROM, '/menu'],
    ['a Matrix teacher (Matrix has its own offer)', NEW_TEACHER, 'mtx:15550100001', 'Hi'],
    ['no user', null, FROM, 'Hi'],
  ])('not for %s', async (_label, user, from, body) => {
    expect(await Onboarding.maybeStartFirstContact(user, from, body, 'en')).toBe(false);
    expect(WhatsAppService.sendMessage).not.toHaveBeenCalled();
  });

  test('RUMI_FEATURE_FIRST_CONTACT_ONBOARDING=off keeps the old first contact', async () => {
    overrides.load({ RUMI_FEATURE_FIRST_CONTACT_ONBOARDING: 'off' });
    expect(await Onboarding.maybeStartFirstContact(NEW_TEACHER, FROM, 'Hi', 'en')).toBe(false);
  });

  test('a failure never swallows the message: the teacher is answered normally', async () => {
    WhatsAppService.sendMessage.mockRejectedValueOnce(new Error('send failed'));
    expect(await Onboarding.maybeStartFirstContact(NEW_TEACHER, FROM, 'Hi', 'en')).toBe(false);
  });
});

describe('home screen', () => {
  test('after registration: a celebration with their name and three home buttons', async () => {
    await Onboarding.sendHome(FROM, { name: 'Priya', celebrate: true });

    const [to, { body, buttons }] = WhatsAppService.sendInteractiveButtons.mock.calls[0];
    expect(to).toBe(FROM);
    expect(body).toMatch(/You're all set, Priya!/);
    expect(body).toMatch(/Type \*menu\* anytime/);
    expect(buttons.map((b) => b.id)).toEqual(['home_lesson_plan', 'home_coaching', 'home_more']);
    expect(buttons.every((b) => b.title.length <= 20)).toBe(true);
  });

  test('after a lesson plan: "what next" with a coaching tip and another-plan / menu buttons', async () => {
    await Onboarding.sendHome(FROM, { next: true });

    const [, { body, buttons }] = WhatsAppService.sendInteractiveButtons.mock.calls[0];
    expect(body).toMatch(/record your class/i);
    expect(body).toMatch(/What would you like to do next\?/);
    expect(buttons.map((b) => b.title)).toEqual(['📝 Another plan', '🎧 Coaching', '🏠 Menu']);
  });

  test('button labels go through the language guard for the recipient', async () => {
    Guard.translateLabelsFor.mockResolvedValueOnce(['📝 पाठ योजना', '🎧 कोचिंग', '✨ और']);
    await Onboarding.sendHome(FROM, { name: 'Priya', celebrate: true });

    expect(Guard.translateLabelsFor).toHaveBeenCalledWith(FROM, ['📝 Lesson plan', '🎧 Coaching', '✨ More']);
    const [, { buttons }] = WhatsAppService.sendInteractiveButtons.mock.calls[0];
    expect(buttons[0].title).toBe('📝 पाठ योजना');
  });
});

describe('home buttons', () => {
  const user = { id: 'u1', preferred_language: 'hi' };

  test.each([
    ['home_lesson_plan', 'startLessonPlan'],
    ['home_coaching', 'startCoaching'],
  ])('%s opens %s in the teacher\'s language', async (buttonId, method) => {
    expect(await Onboarding.handleHomeButton(user, FROM, buttonId)).toBe(true);
    expect(MenuService[method]).toHaveBeenCalledWith('u1', 'sess-1', FROM, 'hi');
  });

  test('home_more opens the full menu', async () => {
    expect(await Onboarding.handleHomeButton(user, FROM, 'home_more')).toBe(true);
    expect(MenuService.sendMenu).toHaveBeenCalledWith(FROM, 'u1', 'sess-1', 'hi');
  });

  test('any other id is not a home button', async () => {
    expect(await Onboarding.handleHomeButton(user, FROM, 'menu_lesson_plan')).toBe(false);
  });
});

describe('copy', () => {
  test('coaching instructions state the deployment\'s minimum recording length', () => {
    process.env.COACHING_MIN_AUDIO_SECONDS = '120';
    expect(Onboarding.coachingInstructions('en')).toMatch(/at least 2 minutes/);
    delete process.env.COACHING_MIN_AUDIO_SECONDS;
    expect(Onboarding.coachingInstructions('en')).toMatch(/at least 15 minutes/);
  });

  test('the lesson-plan prompt asks for subject, topic and grade and sets a time expectation', () => {
    expect(Onboarding.lessonPlanPrompt('en')).toMatch(/subject, topic and grade/);
    expect(Onboarding.lessonPlanPrompt('en')).toMatch(/about 2 minutes/);
  });

  test('Urdu keeps its own copy', () => {
    expect(Onboarding.lessonPlanPrompt('ur')).toMatch(/لیسن پلان/);
    expect(Onboarding.coachingInstructions('ur')).toMatch(/کوچنگ/);
  });

  test('a waiting tip is always one of the classroom tips', () => {
    expect(Onboarding.waitingTip(() => 0)).toMatch(/\w/);
    expect(Onboarding.waitingTip(() => 0.999)).toMatch(/\w/);
  });

  test('isOpener: short openers yes, questions and commands no', () => {
    expect(Onboarding.isOpener('Hi')).toBe(true);
    expect(Onboarding.isOpener('Assalam o alaikum')).toBe(true);
    expect(Onboarding.isOpener('नमस्ते')).toBe(true);
    expect(Onboarding.isOpener('Can you help?')).toBe(false);
    expect(Onboarding.isOpener('/register')).toBe(false);
    expect(Onboarding.isOpener('')).toBe(false);
  });
});
