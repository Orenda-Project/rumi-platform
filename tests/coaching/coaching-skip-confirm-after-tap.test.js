/**
 * A teacher who just tapped Coaching and was asked for their recording is not
 * asked "is this classroom audio you'd like me to analyze?" when it arrives:
 * the recording goes straight to transcription. A recording that arrives
 * without that request (or long after it) is still asked about.
 */

jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

let mockChatState = null;
let mockMenuRow = null;
jest.mock('../../bot/shared/config/supabase', () => ({
  from: jest.fn((table) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      not: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => (table === 'conversations'
        ? { data: mockMenuRow, error: null }
        : { data: { conversation_state: mockChatState }, error: null }),
    };
    return chain;
  }),
}));
jest.mock('../../bot/shared/services/coaching/coaching-session.service', () => ({
  initiateSession: jest.fn(async () => ({ id: 'cs-1' })),
  handleConfirmation: jest.fn(async () => ({ confirmed: true, session: { id: 'cs-1', audio_id: 'audio-1' } })),
}));
jest.mock('../../bot/shared/services/coaching/coaching-job-queue.service', () => ({
  queueTranscription: jest.fn(async () => 'job-1'),
}));
for (const m of ['transcription-processor', 'lesson-plan-processor', 'analysis-processor',
  'reflective-conversation', 'report-generator', 'coaching-helpers']) {
  jest.mock(`../../bot/shared/services/coaching/${m}.service`, () => ({}));
}

const Orchestrator = require('../../bot/shared/services/coaching-orchestrator.service');
const SessionService = require('../../bot/shared/services/coaching/coaching-session.service');
const JobQueue = require('../../bot/shared/services/coaching/coaching-job-queue.service');
const { hasDeclaredDcIntent } = require('../../bot/shared/services/coaching/coaching-intent');

beforeEach(() => { jest.clearAllMocks(); mockChatState = null; mockMenuRow = null; });

test('just tapped Coaching: no question, straight to transcription', async () => {
  mockChatState = { current_state: 'AWAITING_CLASSROOM_AUDIO', awaiting_audio_since: new Date().toISOString() };

  await Orchestrator.initiateCoachingSession('t-1', 'chat-1', 'audio-1', '919812345678', 1200);

  expect(SessionService.initiateSession).toHaveBeenCalledWith('t-1', 'chat-1', 'audio-1', '919812345678', 1200, { askToConfirm: false });
  expect(SessionService.handleConfirmation).toHaveBeenCalledWith('cs-1', '919812345678', true);
  expect(JobQueue.queueTranscription).toHaveBeenCalledWith('cs-1', { from: '919812345678', audioId: 'audio-1' });
});

test('the menu\'s Coaching choice (stored on the conversation, zone-less UTC time) counts too', async () => {
  const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString().replace('Z', '');
  mockMenuRow = { current_state: 'AWAITING_CLASSROOM_AUDIO', created_at: twoMinutesAgo };

  await Orchestrator.initiateCoachingSession('t-1', 'chat-1', 'audio-1', '919812345678', 150);

  expect(SessionService.initiateSession).toHaveBeenCalledWith('t-1', 'chat-1', 'audio-1', '919812345678', 150, { askToConfirm: false });
  expect(JobQueue.queueTranscription).toHaveBeenCalled();
});

test('a menu choice for something else is not a coaching request', async () => {
  mockMenuRow = { current_state: 'AWAITING_VIDEO_TOPIC', created_at: new Date().toISOString() };

  await Orchestrator.initiateCoachingSession('t-1', 'chat-1', 'audio-1', '919812345678', 150);

  expect(SessionService.initiateSession).toHaveBeenCalledWith('t-1', 'chat-1', 'audio-1', '919812345678', 150, { askToConfirm: true });
});

test('a recording nobody asked for is still asked about', async () => {
  mockChatState = { current_state: 'IDLE' };

  await Orchestrator.initiateCoachingSession('t-1', 'chat-1', 'audio-1', '919812345678', 1200);

  expect(SessionService.initiateSession).toHaveBeenCalledWith('t-1', 'chat-1', 'audio-1', '919812345678', 1200, { askToConfirm: true });
  expect(SessionService.handleConfirmation).not.toHaveBeenCalled();
  expect(JobQueue.queueTranscription).not.toHaveBeenCalled();
});

test('the request is stale after two hours', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  expect(hasDeclaredDcIntent({ current_state: 'AWAITING_CLASSROOM_AUDIO', awaiting_audio_since: '2026-12-14T11:00:00Z' }, now)).toBe(true);
  expect(hasDeclaredDcIntent({ current_state: 'AWAITING_CLASSROOM_AUDIO', awaiting_audio_since: '2026-12-14T09:00:00Z' }, now)).toBe(false);
});
