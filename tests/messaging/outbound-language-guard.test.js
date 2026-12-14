'use strict';
/**
 * A teacher who chose a language must not read English. Much of the bot's
 * fixed copy exists only in English/Urdu/Arabic/Spanish ("I'm preparing a
 * detailed five-step lesson plan...", "Want to see how?"), so every outbound
 * text passes the guard just before it is sent: English is translated into the
 * recipient's chosen language, the leak is logged, and the send itself never
 * fails because of it. Ported from the Nova Escola instance, where the target
 * was one deployment-wide language; here it is each teacher's own.
 */

const LEAKED = "I'm preparing a detailed five-step lesson plan for you. Please wait a moment...";
const HINDI = 'मैं आपके लिए पाँच चरणों वाली एक विस्तृत पाठ योजना तैयार कर रही हूँ। कृपया थोड़ा इंतज़ार करें...';

function load({ reply = HINDI, fail = false, user = { preferred_language: 'hi', language_locked: true }, env = {} } = {}) {
  jest.resetModules();
  const create = jest.fn(async () => {
    if (fail) throw new Error('provider down');
    return { choices: [{ message: { content: reply } }] };
  });
  const logToFile = jest.fn();
  const lookup = jest.fn(async () => ({ data: user, error: null }));
  jest.doMock('../../bot/shared/utils/logger', () => ({ logToFile, logWarn: jest.fn() }));
  jest.doMock('../../bot/shared/services/llm-client', () => ({ getClient: () => ({ chat: { completions: { create } } }) }));
  jest.doMock('../../bot/shared/config/supabase', () => {
    const chain = { select: () => chain, eq: () => chain, limit: () => chain, maybeSingle: lookup };
    return { from: jest.fn(() => chain) };
  });
  const overrides = require('../../bot/shared/config/feature-overrides');
  overrides.load(env);
  const guard = require('../../bot/shared/services/messaging/outbound-language-guard');
  return { guard, create, logToFile, lookup };
}

afterEach(() => {
  jest.resetModules();
});

describe('looksEnglish', () => {
  const { looksEnglish } = require('../../bot/shared/services/messaging/outbound-language-guard');

  test.each([
    LEAKED,
    'I can create detailed lesson plans for any topic! Want to see how? 🎥',
    "No problem! Just tell me what you want to teach (subject, topic, grade level), and I'll create a detailed 5-step lesson plan with activities.",
    'Sorry, there was an error creating the lesson plan. Please try again.',
  ])('English: %s', (text) => expect(looksEnglish(text)).toBe(true));

  test.each([
    HINDI,
    '✅ भाषा हिंदी पर सेट हो गई। अब मैं हिंदी में जवाब दूँगा।',
    'میں آپ کے لیے ایک تفصیلی پانچ مرحلہ سبق کا منصوبہ تیار کر رہی ہوں۔',
    'ok',
    'Reply with 1, 2 or 3',
    'Type /menu or /language: https://example.org/the/path/of/your/file',
  ])('not English: %s', (text) => expect(looksEnglish(text)).toBe(false));
});

describe('targetLanguageFor', () => {
  // Loaded together so the guard and the test share one feature-overrides instance.
  let targetLanguageFor;
  let overrides;
  beforeEach(() => {
    jest.resetModules();
    overrides = require('../../bot/shared/config/feature-overrides');
    ({ targetLanguageFor } = require('../../bot/shared/services/messaging/outbound-language-guard'));
  });

  test('a teacher who chose a non-English language gets that language', () => {
    expect(targetLanguageFor({ preferred_language: 'hi', language_locked: true })).toBe('hi');
  });

  test('an English teacher, or one with no language yet, is never translated for', () => {
    expect(targetLanguageFor({ preferred_language: 'en', language_locked: true })).toBeNull();
    expect(targetLanguageFor({ preferred_language: null, language_locked: true })).toBeNull();
    expect(targetLanguageFor(null)).toBeNull();
  });

  test('an unlocked teacher on an auto-detect deployment is left alone', () => {
    overrides.load({});
    expect(targetLanguageFor({ preferred_language: 'ur', language_locked: false })).toBeNull();
  });

  test('with auto-detection off, the stored language is the teacher\'s language even if unlocked', () => {
    overrides.load({ RUMI_FEATURE_LANGUAGE_AUTODETECT: 'off' });
    expect(targetLanguageFor({ preferred_language: 'ur', language_locked: false })).toBe('ur');
    overrides.load({});
  });
});

describe('ensureFor', () => {
  test('English to a Hindi teacher is translated into Hindi, logged as a leak, and cached', async () => {
    const { guard, create, logToFile } = load();
    expect(await guard.ensureFor('919812345678', LEAKED)).toBe(HINDI);
    expect(await guard.ensureFor('919812345678', LEAKED)).toBe(HINDI);
    expect(create).toHaveBeenCalledTimes(1);
    const system = create.mock.calls[0][0].messages[0].content;
    expect(system).toMatch(/Hindi/);
    expect(system).toMatch(/menu, register/);
    expect(logToFile).toHaveBeenCalledWith(expect.stringMatching(/language\.leak/), expect.objectContaining({ outcome: 'translated', language: 'hi' }));
  });

  test('text already in the teacher\'s language goes out as is, with no model call', async () => {
    const { guard, create } = load();
    expect(await guard.ensureFor('919812345678', HINDI)).toBe(HINDI);
    expect(create).not.toHaveBeenCalled();
  });

  test('an English-language teacher receives English unchanged and the model is never called', async () => {
    const { guard, create } = load({ user: { preferred_language: 'en', language_locked: true } });
    expect(await guard.ensureFor('15550100001', LEAKED)).toBe(LEAKED);
    expect(create).not.toHaveBeenCalled();
  });

  test('a recipient with no users row (a group, an unknown number) is left alone', async () => {
    const { guard, create } = load({ user: null });
    expect(await guard.ensureFor('15550100009', LEAKED)).toBe(LEAKED);
    expect(create).not.toHaveBeenCalled();
  });

  test('a failed translation never blocks the send: the original goes out', async () => {
    const { guard } = load({ fail: true });
    expect(await guard.ensureFor('919812345678', LEAKED)).toBe(LEAKED);
  });

  test('RUMI_FEATURE_LANGUAGE_GUARD=off switches the guard off', async () => {
    const { guard, create, lookup } = load({ env: { RUMI_FEATURE_LANGUAGE_GUARD: 'off' } });
    expect(await guard.ensureFor('919812345678', LEAKED)).toBe(LEAKED);
    expect(create).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  test('non-text values pass through untouched', async () => {
    const { guard, create } = load();
    expect(await guard.ensureFor('919812345678', undefined)).toBeUndefined();
    expect(await guard.ensureFor('919812345678', '')).toBe('');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('guardSendArgs (what the messaging router rewrites)', () => {
  test('a plain message, a document caption and a button body are each guarded; button titles are not', async () => {
    const { guard } = load();
    const to = '919812345678';

    expect(await guard.guardSendArgs('sendMessage', [to, LEAKED])).toEqual([to, HINDI]);
    expect(await guard.guardSendArgs('sendDocument', [to, '/tmp/x.pdf', 'x.pdf', LEAKED])).toEqual([to, '/tmp/x.pdf', 'x.pdf', HINDI]);

    const buttons = [{ id: 'a', title: 'Show me!' }];
    const [, options] = await guard.guardSendArgs('sendInteractiveButtons', [to, { body: LEAKED, buttons }]);
    expect(options).toEqual({ body: HINDI, buttons });
  });

  test('methods that carry no teacher-facing text are passed through as the same array', async () => {
    const { guard, create } = load();
    const args = ['919812345678', Buffer.from('x')];
    expect(await guard.guardSendArgs('sendAudio', args)).toBe(args);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('translateLabelsFor (button labels)', () => {
  const LABELS = ['📝 Lesson plan', '🎧 Coaching', '✨ More'];

  test('labels are translated for a Hindi teacher, one call, each within 20 characters', async () => {
    const { guard, create } = load({ reply: '📝 पाठ योजना\n🎧 कोचिंग\n✨ और विकल्प जो बहुत लंबे हैं' });
    const out = await guard.translateLabelsFor('919812345678', LABELS);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe('📝 पाठ योजना');
    expect(out.every((l) => l.length <= 20)).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].messages[0].content).toMatch(/button labels/);
  });

  test('an English teacher keeps the labels and the model is never called', async () => {
    const { guard, create } = load({ user: { preferred_language: 'en', language_locked: true } });
    expect(await guard.translateLabelsFor('15550100001', LABELS)).toEqual(LABELS);
    expect(create).not.toHaveBeenCalled();
  });

  test('a reply with the wrong number of lines keeps the labels as written', async () => {
    const { guard } = load({ reply: 'only one line' });
    expect(await guard.translateLabelsFor('919812345678', LABELS)).toEqual(LABELS);
  });
});
