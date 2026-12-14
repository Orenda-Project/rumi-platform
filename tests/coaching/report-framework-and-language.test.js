/**
 * An OECD coaching report is drawn by the designed (hero) renderer, in the
 * teacher's language.
 *
 * Seen live with a Hindi teacher: the report reached the renderer registry
 * with framework "undefined" (only the MEWAKA transformer stamped it), so it
 * was the plain PDFKit fallback; and its language came from the recording
 * (English lesson audio), not the teacher, because the session query never
 * fetched users.preferred_language. The commitment card and voice debrief
 * picked their language the same way.
 */

jest.mock('axios', () => ({}), { virtual: true });
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/config/supabase', () => {
  const chain = {
    select: () => chain, eq: () => chain, neq: async () => ({ count: 0, error: null }),
    update: () => ({ eq: async () => ({ error: null }) }),
  };
  return { from: jest.fn(() => chain) };
});
jest.mock('../../bot/shared/services/coaching/own-coaching', () => ({ ownCoaching: (q) => q }));
jest.mock('../../bot/shared/services/gpt5-mini.service', () => ({}));
jest.mock('../../bot/shared/services/content.service', () => ({}));
jest.mock('../../bot/shared/services/audio.service', () => ({}));
jest.mock('../../bot/shared/services/whatsapp.service', () => ({}));
jest.mock('../../bot/shared/services/feature-linker.service', () => ({}));
jest.mock('../../bot/shared/storage/r2', () => ({ isR2Configured: () => false }));
jest.mock('../../bot/shared/services/coaching/report-transformers/report-transformer-dispatch', () => ({
  getReportTransformer: () => () => ({ teacherName: 'Jahanzeb', totalScore: 87 }),
}));
const mockRender = jest.fn(async () => Buffer.from('%PDF'));
jest.mock('../../bot/shared/services/pdf-report.service', () => ({
  generateClassroomObservationReport: (...a) => mockRender(...a),
}));

const ReportGenerator = require('../../bot/shared/services/coaching/report-generator.service');

const session = {
  id: 'cs-1',
  user_id: 't-1',
  transcript_language: 'en',
  analysis_data: { framework: 'oecd' },
  users: { phone_number: '919812345678', first_name: 'Jahanzeb', preferred_language: 'hi' },
};

test('the renderer is told the framework, so OECD gets the designed report, not the plain fallback', async () => {
  await ReportGenerator.generatePDFReport(session, 'Jahanzeb', { framework: 'oecd' });
  expect(mockRender.mock.calls[0][0].framework).toBe('oecd');
});

test('the designed report is in the teacher\'s language, not the recording\'s', async () => {
  mockRender.mockClear();
  await ReportGenerator.generatePDFReport(session, 'Jahanzeb', { framework: 'oecd', language: 'en' });
  expect(mockRender.mock.calls[0][0]._heroInput.opts.language).toBe('hi');
});

test('the report session query fetches the teacher\'s language', () => {
  const src = require('fs').readFileSync(require.resolve('../../bot/shared/services/coaching/report-generator.service'), 'utf8');
  expect(src).toMatch(/users!inner\(phone_number, first_name, last_name, preferred_language\)/);
});
