/**
 * Menu → Lesson plan opens the lesson-plan form (subject, grade, topic) on a
 * Meta deployment with LESSON_PLAN_FLOW_ID, and keeps the typed
 * "subject, topic and grade" prompt everywhere else. The awaiting-topic state
 * is set either way, so typing the topic still works with the form open.
 */

describe('menu → Lesson plan', () => {
  const META = '15550100001';

  function load({ flowSent = true } = {}) {
    jest.resetModules();
    jest.doMock('../../bot/shared/config/supabase', () => ({ from: jest.fn() }));
    jest.doMock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
    jest.doMock('../../bot/shared/services/llm-client', () => ({ getClient: jest.fn() }));
    jest.doMock('../../bot/shared/database/bot-helpers', () => ({ storeConversation: jest.fn() }));
    jest.doMock('../../bot/shared/services/lesson-planning.service', () => ({}));
    const setex = jest.fn(async () => 'OK');
    jest.doMock('../../bot/shared/services/cache/railway-redis.service', () => ({
      redis: { setex, get: jest.fn(async () => null), del: jest.fn(async () => 1) },
    }));
    const sendFlow = jest.fn().mockResolvedValue(flowSent);
    const sendMessage = jest.fn().mockResolvedValue(true);
    jest.doMock('../../bot/shared/services/whatsapp.service', () => ({ sendFlow, sendMessage }));
    const MenuService = require('../../bot/shared/services/menu.service');
    return { MenuService, sendFlow, sendMessage, setex };
  }

  afterEach(() => {
    delete process.env.CHANNEL_DRIVER;
    delete process.env.LESSON_PLAN_FLOW_ID;
  });

  it('opens the form on Meta when LESSON_PLAN_FLOW_ID is set, and still waits for a typed topic', async () => {
    process.env.CHANNEL_DRIVER = 'meta';
    process.env.LESSON_PLAN_FLOW_ID = '4455667788';
    const { MenuService, sendFlow, sendMessage, setex } = load();

    await MenuService.startLessonPlan('u1', 's1', META, 'hi');

    expect(sendFlow).toHaveBeenCalledWith(META, expect.objectContaining({
      flowId: '4455667788',
      flowToken: 'lpform_u1',
      buttonText: 'Open form',
    }));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(setex).toHaveBeenCalledWith('user:u1:awaiting_lesson_plan_topic', 300, expect.any(String));
  });

  it('keeps the typed prompt with no Flow id configured', async () => {
    process.env.CHANNEL_DRIVER = 'meta';
    const { MenuService, sendFlow, sendMessage, setex } = load();

    await MenuService.startLessonPlan('u1', 's1', META, 'en');

    expect(sendFlow).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(META, expect.stringMatching(/subject, topic and grade/));
    expect(setex).toHaveBeenCalled();
  });

  it('keeps the typed prompt on a channel without native Flows', async () => {
    process.env.LESSON_PLAN_FLOW_ID = '4455667788';
    const { MenuService, sendFlow, sendMessage } = load();

    await MenuService.startLessonPlan('u1', 's1', 'mtx:15550100001', 'en');

    expect(sendFlow).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith('mtx:15550100001', expect.stringMatching(/subject, topic and grade/));
  });

  it('falls back to the typed prompt when the form fails to send', async () => {
    process.env.CHANNEL_DRIVER = 'meta';
    process.env.LESSON_PLAN_FLOW_ID = '4455667788';
    const { MenuService, sendFlow, sendMessage } = load({ flowSent: false });

    await MenuService.startLessonPlan('u1', 's1', META, 'en');

    expect(sendFlow).toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(META, expect.stringMatching(/subject, topic and grade/));
  });
});
