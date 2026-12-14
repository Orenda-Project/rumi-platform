/**
 * A plan PDF's text is stored on its lesson_plans row. Indic-script PDFs (a
 * Hindi plan) extract with NUL characters, and Postgres refuses any text value
 * containing \u0000 ("unsupported Unicode escape sequence"), so a Hindi plan
 * was delivered but never saved: missing from the teacher's history, the
 * portal and lesson-plan fidelity. The extracted text is now cleaned.
 */

const { mockBotDependency } = require('../../_helpers/mock-bot-dependency');

const EXTRACTED = '\u0000पाठ योजना: भिन्न\u0000\n\nचरण 1: परिचय\tकक्षा 4\u0007 — छात्र एक रोटी को बराबर भागों में बाँटते हैं और भिन्न की अवधारणा समझते हैं।\u0000';

mockBotDependency('pdf-parse', () => jest.fn(async () => ({ text: EXTRACTED })));
jest.mock('fs', () => ({ ...jest.requireActual('fs'), readFileSync: jest.fn(() => Buffer.from('%PDF')) }));
jest.mock('../../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));

const { planContentFromPdfFile } = require('../../../bot/shared/services/coaching/fidelity/lesson-plan-text');

test('the stored plan text has no NUL or other control characters, and keeps its words and line breaks', async () => {
  const content = await planContentFromPdfFile('/tmp/plan.pdf');

  expect(content).not.toBeNull();
  expect(content.plan_text).not.toMatch(/[\u0000-\u0008]/);
  expect(content.plan_text).toMatch(/^पाठ योजना: भिन्न\n\nचरण 1: परिचय\tकक्षा 4 — /);
});
