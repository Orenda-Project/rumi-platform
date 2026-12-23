/**
 * A Hindi teacher's coaching report and commitment card are written in Hindi,
 * in Devanagari, and drawn with an embedded Devanagari font.
 *
 * Seen live: both came out in English for a Hindi teacher (the report and card
 * prompts only knew English, Urdu, Arabic and Kiswahili), and their embedded
 * fonts (Lexend, Fraunces) have no Indian-script glyphs at all.
 */

jest.mock('jsonrepair', () => ({ jsonrepair: (s) => s }), { virtual: true });
jest.mock('dotenv', () => ({ config: () => ({}) }), { virtual: true });
jest.mock('../../bot/shared/utils/logger', () => ({ logToFile: jest.fn() }));
jest.mock('../../bot/shared/services/gpt5-mini.service', () => ({}));

const { indicFamilyFor, indicFontFaces, fontStack } = require('../../bot/shared/services/coaching/indic-fonts');
const { buildCardHtml } = require('../../bot/shared/services/coaching/coaching-card/card-template');
const { buildHeroReportHtml } = require('../../bot/shared/services/coaching/report-v2/hero-report.template');
const { buildPrompt: cardPrompt } = require('../../bot/shared/services/coaching/coaching-card/commitment-card.service');
const { buildPrompt: narrativePrompt } = require('../../bot/shared/services/coaching/report-v2/narrative.service');

test.each([
  ['hi', 'NotoSansDevanagari'], ['mr', 'NotoSansDevanagari'], ['bn', 'NotoSansBengali'],
  ['te', 'NotoSansTelugu'], ['ta-IN', 'NotoSansTamil'], ['kn', 'NotoSansKannada'],
])('%s is drawn with %s, embedded in both weights', (code, family) => {
  expect(indicFamilyFor(code)).toBe(family);
  const css = indicFontFaces(code);
  expect(css).toMatch(new RegExp(`font-family:'${family}';font-weight:400;src:url\\(data:font/ttf;base64,[A-Za-z0-9+/]{1000}`));
  expect(css).toMatch(new RegExp(`font-family:'${family}';font-weight:700;src:url\\(data:font/ttf;base64,[A-Za-z0-9+/]{1000}`));
});

test('scripts the brand fonts already draw get no extra font', () => {
  for (const code of ['en', 'ur', 'ar', 'sw', 'es', null]) {
    expect(indicFamilyFor(code)).toBeNull();
    expect(indicFontFaces(code)).toBe('');
  }
  expect(fontStack('en', 'Lexend')).toBe("'Lexend',sans-serif");
  expect(fontStack('hi', 'Lexend')).toBe("'Lexend','NotoSansDevanagari',sans-serif");
});

test('the Hindi card embeds the Devanagari font, has Hindi labels, and no letter-spacing', () => {
  const html = buildCardHtml({ commitment: 'हम', action: 'अगली कक्षा', highlights: [], lesson_label: 'गणित' }, { language: 'hi' });
  expect(html).toContain("font-family:'NotoSansDevanagari'");
  expect(html).toContain('आपका वादा · अगली कक्षा');
  expect(html).not.toMatch(/letter-spacing:\.1/);
});

test('the Hindi report embeds the Devanagari font and has Hindi labels', () => {
  const html = buildHeroReportHtml({ language: 'hi', teacherName: 'T', narrative: {}, score: {}, groups: [], trend: [] });
  expect(html).toContain("font-family:'NotoSansDevanagari'");
  expect(html).toContain('आपके पढ़ाने का उत्सव');
  expect(html).not.toMatch(/letter-spacing:\.(2|14)em/);
});

test('the card and report prompts ask for Hindi in Devanagari', () => {
  const card = cardPrompt('hi', { strengths: [], growth_opportunities: [] }, { question: 'q', answer: 'अगली बार मैं पट्टी दूँगी' });
  expect(card).toMatch(/IN HINDI/);
  expect(card).toMatch(/Devanagari script/);
  const report = narrativePrompt({ scores: {} }, { transcript: 'T: hi', language: 'hi', teacherName: 'T' });
  expect(report).toMatch(/everyday Hindi in Devanagari script/);
});

test('English, Urdu and Kiswahili prompts are unchanged in kind', () => {
  expect(narrativePrompt({ scores: {} }, { language: 'en', teacherName: 'T' })).toMatch(/warm, specific English/);
  expect(cardPrompt('ur', { strengths: [], growth_opportunities: [] }, { answer: 'abc' })).toMatch(/IN URDU/);
});
