/**
 * The lesson-plan form: its Flow JSON, the endpoint that fills it (subjects
 * for the teacher's country, grades, translated copy, saved subject and
 * grade), and the submission that starts the plan like a typed topic does.
 */

const fs = require('fs');
const path = require('path');

const FLOW_JSON = path.resolve(__dirname, '../../docs/flows/lesson-plan-request-flow.json');

const TEACHER = {
  id: 'u1',
  phone_number: '15550100001',
  preferred_language: 'hi',
  language_locked: true,
  country: 'IN',
  grades_taught: '["grade_4","grade_5"]',
  subjects_taught: ['maths'],
};

function mockSupabase(row) {
  const chain = {
    select: jest.fn(() => chain),
    eq: jest.fn(() => chain),
    maybeSingle: jest.fn(async () => ({ data: row, error: null })),
  };
  return { from: jest.fn(() => chain) };
}

function loadForm({ teacher = TEACHER, translate = (labels) => labels } = {}) {
  jest.resetModules();
  jest.doMock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
  jest.doMock('../../bot/shared/config/supabase', () => mockSupabase(teacher));
  const translateLabelsFor = jest.fn(async (to, labels) => translate(labels));
  jest.doMock('../../bot/shared/services/messaging/outbound-language-guard', () => ({ translateLabelsFor }));
  jest.doMock('../../bot/shared/services/whatsapp.service', () => ({ sendFlow: jest.fn(), sendMessage: jest.fn() }));
  const LessonPlanForm = require('../../bot/shared/services/lesson-plan-form.service');
  return { LessonPlanForm, translateLabelsFor };
}

describe('lesson-plan form Flow JSON', () => {
  const flow = JSON.parse(fs.readFileSync(FLOW_JSON, 'utf8'));
  const screen = flow.screens[0];
  const form = screen.layout.children[0];

  it('is one terminal screen on Flow JSON 6.3 with a data endpoint', () => {
    expect(flow.version).toBe('6.3');
    expect(flow.data_api_version).toBe('3.0');
    expect(flow.screens).toHaveLength(1);
    expect(screen.id).toBe('LESSON_PLAN_FORM');
    expect(screen.terminal).toBe(true);
  });

  it('completes with every field the submission handler reads', () => {
    const footer = form.children.find((c) => c.type === 'Footer');
    expect(footer['on-click-action'].name).toBe('complete');
    expect(Object.keys(footer['on-click-action'].payload).sort()).toEqual(['details', 'grade', 'subject', 'topic']);
  });

  it('asks for the topic, and never labels a field "(optional)" (WhatsApp adds that itself)', () => {
    const topic = form.children.find((c) => c.name === 'topic');
    expect(topic.required).toBe(true);
    const labels = form.children.filter((c) => c.label).map((c) => c.label);
    labels.forEach((label) => expect(label).not.toMatch(/optional/i));
  });

  it('declares every data key the endpoint sends', async () => {
    const { LessonPlanForm } = loadForm();
    const data = await LessonPlanForm.formData(TEACHER);
    expect(Object.keys(data).sort()).toEqual(Object.keys(screen.data).sort());
  });
});

describe('lesson-plan form data', () => {
  it('offers the teacher\'s country subjects and pre-selects their saved subject and grade', async () => {
    const { LessonPlanForm } = loadForm();
    const data = await LessonPlanForm.formData(TEACHER);
    const subjectIds = data.subjects.map((s) => s.id);
    expect(subjectIds).toEqual(expect.arrayContaining(['hindi', 'evs', 'maths']));
    expect(subjectIds).not.toContain('islamiat');
    expect(data.init_subject).toBe('maths');
    expect(data.init_grade).toBe('grade_4');
    expect(data.grades.length).toBeGreaterThan(10);
  });

  it('leaves the dropdowns unselected when nothing is saved', async () => {
    const teacher = { ...TEACHER, grades_taught: null, subjects_taught: [] };
    const { LessonPlanForm } = loadForm({ teacher });
    const data = await LessonPlanForm.formData(teacher);
    expect(data).not.toHaveProperty('init_subject');
    expect(data).not.toHaveProperty('init_grade');
  });

  it('shows the copy and option titles in the teacher\'s language, keeping the ids', async () => {
    const { LessonPlanForm } = loadForm({ translate: (labels) => labels.map((l) => `हि ${l}`) });
    const data = await LessonPlanForm.formData(TEACHER);
    expect(data.heading).toMatch(/^हि /);
    expect(data.intro).toMatch(/^हि /);
    expect(data.subjects.find((s) => s.id === 'maths').title).toBe('हि Maths');
    expect(data.grades.find((g) => g.id === 'grade_4').title).toBe('हि Grade 4');
  });

  it('names the topic field so it cannot translate to the same word as the subject', async () => {
    const { LessonPlanForm } = loadForm();
    const data = await LessonPlanForm.formData(TEACHER);
    expect(data.topic_label).toBe('Lesson topic');
    expect(data.topic_label).not.toBe(data.subject_label);
  });

  it('shows the field labels, hints and button in the teacher\'s language, within WhatsApp\'s limits', async () => {
    const { LessonPlanForm } = loadForm({ translate: (labels) => labels.map((l) => `हि ${l}`) });
    const data = await LessonPlanForm.formData(TEACHER);
    ['subject_label', 'grade_label', 'topic_label', 'details_label', 'topic_hint', 'details_hint', 'button']
      .forEach((key) => expect(data[key]).toMatch(/^हि /));
    ['subject_label', 'grade_label', 'topic_label', 'details_label']
      .forEach((key) => expect([...data[key]].length).toBeLessThanOrEqual(20));
  });

  it('reads saved grades written as an array, JSON text or comma text', () => {
    const { LessonPlanForm } = loadForm();
    const { savedValues } = LessonPlanForm._internal;
    expect(savedValues(['grade_3'])).toEqual(['grade_3']);
    expect(savedValues('["grade_3","grade_4"]')).toEqual(['grade_3', 'grade_4']);
    expect(savedValues('{grade_3,grade_4}')).toEqual(['grade_3', 'grade_4']);
    expect(savedValues('grade_3, grade_4')).toEqual(['grade_3', 'grade_4']);
    expect(savedValues(null)).toEqual([]);
  });

  it('builds the request the lesson-plan pipeline reads, with every part named', () => {
    const { LessonPlanForm } = loadForm();
    expect(LessonPlanForm.requestText({ subject: 'maths', grade: 'grade_4', topic: ' Fractions ', details: 'Use a pizza' }, 'IN'))
      .toBe('Topic: Fractions. Subject: Maths. Grade: Grade 4. Details: Use a pizza.');
    expect(LessonPlanForm.requestText({ topic: 'Plants' })).toBe('Topic: Plants.');
  });

  it('carries the teacher id in its flow token', () => {
    const { LessonPlanForm } = loadForm();
    expect(LessonPlanForm.userIdFromToken(LessonPlanForm.flowTokenFor('abc-123'))).toBe('abc-123');
    expect(LessonPlanForm.userIdFromToken('u1:registration:1')).toBeNull();
  });
});

describe('lesson-plan form endpoint', () => {
  function loadEndpoint(teacher = TEACHER) {
    loadForm({ teacher });
    jest.doMock('../../bot/shared/services/flow-encryption.service', () => ({
      handlePing: () => ({ data: { status: 'active' } }),
      createErrorResponse: (message) => ({ data: { error: true, error_message: message } }),
    }));
    return require('../../bot/shared/routes/lesson-plan-endpoint');
  }

  it('answers a health ping', async () => {
    const { handleLessonPlanFlowRequest } = loadEndpoint();
    expect(await handleLessonPlanFlowRequest({ action: 'ping' })).toEqual({ data: { status: 'active' } });
  });

  it('opens the form for the teacher in the token', async () => {
    const { handleLessonPlanFlowRequest } = loadEndpoint();
    const response = await handleLessonPlanFlowRequest({ action: 'INIT', flow_token: 'lpform_u1' });
    expect(response.screen).toBe('LESSON_PLAN_FORM');
    expect(response.data.init_subject).toBe('maths');
  });

  it('refuses a token that is not a lesson-plan form token', async () => {
    const { handleLessonPlanFlowRequest } = loadEndpoint();
    const response = await handleLessonPlanFlowRequest({ action: 'INIT', flow_token: 'something-else' });
    expect(response.data.error).toBe(true);
  });
});

describe('lesson-plan form submission', () => {
  function loadHandler({ topic = 'Fractions', waiting = { sessionId: 's9', language: 'hi' } } = {}) {
    jest.resetModules();
    jest.doMock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
    jest.doMock('../../bot/shared/config/supabase', () => mockSupabase(TEACHER));
    const sendMessage = jest.fn();
    jest.doMock('../../bot/shared/services/whatsapp.service', () => ({ sendMessage }));
    jest.doMock('../../bot/shared/handlers/attendance-flow.handler', () => ({}));
    jest.doMock('../../bot/shared/services/attendance-delivery.service', () => ({}));
    jest.doMock('../../bot/shared/routes/reading-assessment-endpoint', () => ({ startAssessment: jest.fn() }));
    const clearAwaitingLessonPlanTopic = jest.fn(async () => {});
    jest.doMock('../../bot/shared/services/menu.service', () => ({
      checkAwaitingLessonPlanTopic: jest.fn(async () => waiting),
      clearAwaitingLessonPlanTopic,
    }));
    const startLessonPlanFromForm = jest.fn(async () => {});
    jest.doMock('../../bot/shared/handlers/text-message.handler', () => ({ startLessonPlanFromForm }));
    const handler = require('../../bot/shared/handlers/flow-response.handler');
    const message = {
      interactive: {
        nfm_reply: {
          response_json: JSON.stringify({ flow_token: 'lpform_u1', subject: 'maths', grade: 'grade_4', topic, details: '' }),
        },
      },
    };
    return { handler, message, sendMessage, startLessonPlanFromForm, clearAwaitingLessonPlanTopic };
  }

  it('starts the plan from the answers, in the teacher\'s language and session', async () => {
    const { handler, message, startLessonPlanFromForm, clearAwaitingLessonPlanTopic } = loadHandler();
    expect(await handler.handleLessonPlanFormFlow(message, '15550100001', 'u1')).toBe(true);
    expect(clearAwaitingLessonPlanTopic).toHaveBeenCalledWith('u1');
    expect(startLessonPlanFromForm).toHaveBeenCalledWith(
      '15550100001',
      'Topic: Fractions. Subject: Maths. Grade: Grade 4.',
      expect.objectContaining({ id: 'u1' }),
      's9',
      'hi',
    );
  });

  it('asks again in chat when the topic is empty', async () => {
    const { handler, message, sendMessage, startLessonPlanFromForm } = loadHandler({ topic: '  ' });
    expect(await handler.handleLessonPlanFormFlow(message, '15550100001', 'u1')).toBe(true);
    expect(startLessonPlanFromForm).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith('15550100001', expect.stringMatching(/topic/));
  });
});
