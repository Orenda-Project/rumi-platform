'use strict';

/**
 * A small test file ("battery") for the library's own tests, in the shape the child's page is served. Every letter list,
 * word, story, question and sum below was written for these tests: none comes from a published reading or maths test.
 *
 * battery(lang) gives the English or the Urdu file of the same form (the tasks are the same in both, as in a real form).
 */

const pad = (n) => String(n).padStart(2, '0');

const EN_LETTERS = ['m', 'T', 'a', 'S', 'p', 'K', 'e', 'D', 'n', 'B', 'o', 'L', 'r', 'G', 'u', 'H', 'i'];
const UR_LETTERS = [
  ['ب', 'بے'], ['م', 'میم'], ['ک', 'کاف'], ['س', 'سین'], ['ر', 'رے'], ['ت', 'تے'], ['ل', 'لام'], ['ن', 'نون'], ['د', 'دال'],
  ['ج', 'جیم'], ['پ', 'پے'], ['گ', 'گاف'], ['ف', 'فے'], ['ش', 'شین'], ['ق', 'قاف'], ['ع', 'عین'], ['ط', 'طوئے'],
];
const EN_WORDS = ['sun', 'hat', 'pen', 'cup', 'map', 'fish', 'tree', 'milk', 'road', 'lamp', 'bird', 'door'];
const UR_WORDS = ['گھر', 'پانی', 'کتاب', 'درخت', 'سورج', 'پھول', 'دروازہ', 'چاند', 'ہوا', 'بارش', 'سڑک', 'دودھ'];

// Five lines of six words.
const EN_STORY = [
  'Sara has a red kite today.',
  'She runs up the green hill.',
  'The wind is strong and cold.',
  'The kite goes high and far.',
  'Sara laughs and waves at it.',
];
const UR_STORY = [
  'علی کے پاس ایک نئی گیند ہے۔',
  'وہ باغ میں دوستوں کے ساتھ کھیلتا ہے۔',
  'شام کو سب بچے گھر جاتے ہیں۔',
];

const EN_QUESTIONS = [
  { q: 'What does Sara have?', accept: ['a kite', 'a red kite'], reject: ['a ball'], line: 1 },
  { q: 'Where does she run?', accept: ['up the hill', 'the hill'], reject: ['to school'], line: 2 },
  { q: 'How is the wind?', accept: ['strong', 'strong and cold'], reject: [], line: 3 },
];
const UR_QUESTIONS = [
  { q: 'علی کے پاس کیا ہے؟', accept: ['گیند', 'نئی گیند'], reject: ['کتاب'], line: 1 },
  { q: 'وہ کہاں کھیلتا ہے؟', accept: ['باغ میں', 'باغ'], reject: [], line: 2 },
];

/** A one-at-a-time list as the page is served it: the first `base` items, then the longer list, in one `items`. */
function cards(id, list, base, { answerOf = (x) => x } = {}) {
  return list.map((x, k) => {
    const show = Array.isArray(x) ? x[0] : x;
    return { id: `${id}.${pad(k + 1)}`, show, target: show, answer: answerOf(x), ...(k >= base ? { ext: true } : {}) };
  });
}

function passage(id, lines) {
  const words = [];
  const table = [];
  lines.forEach((line, n) => {
    const from = words.length;
    line.split(/\s+/).forEach((w) => words.push({ id: `${id}.w${words.length + 1}`, target: w, line: n + 1 }));
    table.push({ n: n + 1, from, to: words.length - 1 });
  });
  return { text: lines.join(' '), lines: table, items: words };
}

function questions(storyId, list) {
  return list.map((x, k) => ({
    id: `${storyId}.q${k + 1}`, prompt: { text: x.q }, needs_line: x.line, accept: x.accept, reject: x.reject, rubric: null, gate: { min_words: (x.line - 1) * 6 + 1 },
  }));
}

function sums(id, list) {
  return list.map(([show, answer], k) => ({ id: `${id}.${pad(k + 1)}`, show, target: answer, answer }));
}

function readingTasks(lang) {
  const en = lang === 'en';
  const letters = en ? EN_LETTERS : UR_LETTERS;
  const story = passage(`${lang}.story_w3`, en ? EN_STORY : UR_STORY);
  const qs = questions(`${lang}.story_w3`, en ? EN_QUESTIONS : UR_QUESTIONS);
  const timed = { response: 'record', present: 'one_at_a_time', time_limit_s: 60, stop: {} };
  return [
    {
      id: `${lang}.letter_names5`, kind: 'grid', subtask: 'letter_name_identification', lang, title: { en: 'Letter names', ur: 'حروف کے نام' }, ...timed,
      base_n: 5, items: cards(`${lang}.letter_names5`, letters, 5, { answerOf: (x) => (Array.isArray(x) ? x[1] : x) }), grid: letters.map((x) => (Array.isArray(x) ? x[0] : x)),
    },
    {
      id: `${lang}.letter_sounds5`, kind: 'grid', subtask: 'letter_sound_identification', lang, title: { en: 'Letter sounds', ur: 'حروف کی آوازیں' }, ...timed,
      items: cards(`${lang}.letter_sounds5`, letters.slice(0, 5), 5, { answerOf: (x) => `/${Array.isArray(x) ? x[0] : x}/` }), grid: letters.slice(0, 5).map((x) => (Array.isArray(x) ? x[0] : x)),
    },
    {
      id: `${lang}.words4`, kind: 'grid', subtask: 'familiar_word_reading', lang, title: { en: 'Words', ur: 'الفاظ' }, ...timed,
      base_n: 5, items: cards(`${lang}.words4`, en ? EN_WORDS : UR_WORDS, 5).map((it, k) => (en && k === 0 ? { ...it, accept: ['son'] } : it)), grid: en ? EN_WORDS : UR_WORDS,
    },
    {
      id: `${lang}.story_w3`, kind: 'passage', subtask: 'oral_reading_fluency', lang, title: { en: 'Story', ur: 'کہانی' }, response: 'record', time_limit_s: 60,
      stop: { first_line_n: story.lines[0].to + 1, first_line_min_correct: 1 }, passage: { text: story.text, lines: story.lines }, items: story.items,
    },
    {
      id: `${lang}.story_comp_w3`, kind: 'questions', subtask: 'reading_comprehension', lang, title: { en: 'Story questions', ur: 'کہانی کے سوال' }, response: 'oral',
      stop: {}, depends_on: { task: `${lang}.story_w3` }, items: qs,
    },
    {
      id: `${lang}.story_mcq_w3`, kind: 'mcq', subtask: 'reading_comprehension', lang, title: { en: 'Story questions', ur: 'کہانی کے سوال' }, response: 'tap',
      stop: {}, depends_on: { task: `${lang}.story_w3` }, items: qs.map((q) => ({ ...q, options: ['one', 'two', 'three', 'four'], target_index: 0 })),
    },
  ];
}

function mathsTasks() {
  const oral = { response: 'record', present: 'one_at_a_time', stop: {}, lang: null };
  return [
    {
      id: 'ma.number_id8', kind: 'oral', subtask: 'number_identification', title: { en: 'Numbers', ur: 'اعداد' }, ...oral, time_limit_s: 60,
      items: sums('ma.number_id8', [7, 12, 25, 40, 63, 88, 104, 350].map((n) => [String(n), n])),
    },
    {
      id: 'ma.discrimination2', kind: 'choice', subtask: 'quantity_discrimination', title: { en: 'Which is bigger', ur: 'کون سا بڑا ہے' }, response: 'tap', stop: {}, options_n: 2,
      items: [{ id: 'ma.discrimination2.01', target: 14, options: [14, 9] }, { id: 'ma.discrimination2.02', target: 52, options: [25, 52] }, { id: 'ma.discrimination2.03', target: 71, options: [71, 17] }],
    },
    {
      id: 'ma.missing4', kind: 'choice', subtask: 'missing_number', title: { en: 'Missing number', ur: 'غائب عدد' }, response: 'tap', stop: {}, options_n: 3,
      items: [{ id: 'ma.missing4.01', target: 6, options: [5, 6, 8], shown: '4, 5, _, 7' }],
    },
    { id: 'ma.add2i', kind: 'oral', subtask: 'mental_addition', title: { en: 'Adding', ur: 'جمع' }, ...oral, time_limit_s: null, items: sums('ma.add2i', [['4 + 5', 9], ['12 + 6', 18], ['7 + 8', 15]]) },
    { id: 'ma.sub2i', kind: 'oral', subtask: 'mental_subtraction', title: { en: 'Taking away', ur: 'تفریق' }, ...oral, time_limit_s: null, items: sums('ma.sub2i', [['9 − 4', 5], ['15 − 7', 8]]) },
    { id: 'ma.mul2i', kind: 'oral', subtask: 'mental_multiplication', title: { en: 'Times', ur: 'ضرب' }, ...oral, time_limit_s: null, items: sums('ma.mul2i', [['3 × 4', 12], ['6 × 5', 30]]) },
  ];
}

function battery(lang = 'en') {
  const tasks = [...readingTasks('ur'), ...readingTasks('en'), ...mathsTasks()];
  const ids = tasks.map((t) => t.id);
  return {
    battery_id: `sa.coach.T1.${lang}`,
    version: 'test-1',
    form: 'coach.T1',
    lang,
    grades: [1, 2, 3],
    full: ids,
    blocks: { B1: ids.filter((id) => id.startsWith('ur.')), B2: ids.filter((id) => id.startsWith('en.')), B3: ids.filter((id) => id.startsWith('ma.')) },
    tasks,
    ui: { one_at_a_time: true, section_recording: true },
  };
}

const FORM = { en: 'sa.coach.T1.en', ur: 'sa.coach.T1.ur' };

module.exports = { battery, FORM, EN_LETTERS, UR_LETTERS, EN_WORDS, UR_WORDS, EN_STORY, UR_STORY };
