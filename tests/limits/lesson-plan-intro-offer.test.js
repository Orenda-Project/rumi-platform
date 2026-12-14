/**
 * The "Want to see how? 🎥" intro offer is for a teacher asking WHAT Rumi can
 * do, not for one already asking for a specific plan.
 *
 * "Make a lesson plan on fractions for grade 4" used to get the offer, then
 * "Just tell me" asked for the subject, topic and grade the teacher had
 * already given. A request that names its topic now goes straight to the
 * lesson plan; a capability question ("can you make lesson plans?") still
 * gets the offer.
 */

jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/services/feature-intro.service', () => ({
  hasSeenIntroVideo: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../bot/shared/services/cache/railway-redis.service', () => ({
  // The raw client: the offer's cooldown and consent keys are read and written here.
  redis: { get: jest.fn().mockResolvedValue(null), setex: jest.fn().mockResolvedValue('OK') },
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue(true),
  exists: jest.fn().mockResolvedValue(false),
  delete: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/whatsapp.service', () => ({
  sendInteractiveButtons: jest.fn().mockResolvedValue(true),
  sendMessage: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../bot/shared/services/lesson-plan-availability', () => ({
  lessonPlansAvailable: () => true,
}));

const FeatureKeywordDetector = require('../../bot/shared/services/feature-keyword-detector.service');
const WhatsAppService = require('../../bot/shared/services/whatsapp.service');

beforeEach(() => jest.clearAllMocks());

describe('isConcreteRequest', () => {
  test.each([
    'Make a lesson plan on fractions for grade 4',
    'create a lesson plan about photosynthesis',
    'Please prepare a lesson plan for class 5 maths',
    'generate lesson plan on the water cycle',
    'grade 3 ke liye fractions par lesson plan बनाओ',
  ])('a request that names its topic: %s', (message) => {
    expect(FeatureKeywordDetector.isConcreteRequest(message, 'lesson_plan')).toBe(true);
  });

  test.each([
    'Can you make lesson plans?',
    'lesson plan',
    'what can you do with lesson plans',
    'I want to make a lesson plan',
  ])('not yet a request with a topic: %s', (message) => {
    expect(FeatureKeywordDetector.isConcreteRequest(message, 'lesson_plan')).toBe(false);
  });

  test('only lesson plans are judged this way', () => {
    expect(FeatureKeywordDetector.isConcreteRequest('make coaching feedback for grade 4', 'coaching')).toBe(false);
  });
});

describe('detectAndOfferVideo', () => {
  test('a lesson-plan request with a topic is not interrupted by the intro offer', async () => {
    const handled = await FeatureKeywordDetector.detectAndOfferVideo(
      'Make a lesson plan on fractions for grade 4', 'u1', '919812345678', 'hi'
    );

    expect(handled).toBe(false);
    expect(WhatsAppService.sendInteractiveButtons).not.toHaveBeenCalled();
  });

  test('a question about lesson plans still gets the offer', async () => {
    const handled = await FeatureKeywordDetector.detectAndOfferVideo(
      'Can you make lesson plans?', 'u1', '919812345678', 'en'
    );

    expect(handled).toBe(true);
    expect(WhatsAppService.sendInteractiveButtons).toHaveBeenCalledTimes(1);
  });
});
