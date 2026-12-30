'use strict';

/**
 * What the model is asked, one prompt per kind of task: a letters card, a list of familiar words, spoken answers to
 * questions, spoken maths, and the optional "is another person heard" check. (A story, and a word list when the
 * `wordsPrompt` switch is off, use the story prompt in scoring/prompts.js.)
 *
 * The wording is kept exactly as it was measured against people's marks: changing a sentence means measuring again.
 * The prompts describe the children the test was built for (a government school in Pakistan, grades 1 to 5, Urdu and
 * English); a deployment elsewhere should re-word them and check the marks against its own.
 * No prompt carries a name: item text and audio only.
 */

const UR_NAMES = () => require('../scoring/task-prompts').UR_NAMES || {}; // eslint-disable-line global-require

// The letter-SOUNDS prompt with the `letterGate` switch on: the card goes without the expected answers, and the
// prompt gains these two sentences (off, the prompt is unchanged)
const LETTER_SOUNDS_BARE = 'The clip may hold bare letter sounds (a consonant said on its own, with no vowel), which a speech-to-text engine often does not register: judge from the audio itself.';
const LETTER_SOUNDS_NO_CHILD = 'If the clip holds only noise, silence or the phone\'s own voice, and no child saying letters, return found: false and every v = "s".';
/** The letters prompt; `variantB` (the `letterGate` switch on, letter sounds) is the card without the expected answers. */
function lettersPrompt({ grade, lang, items, perRow, sound, answers = [], one = false, variantB = false }) {
  const ur = lang === 'ur';
  const names = ur ? UR_NAMES() : {};
  const said = (L, i) => (variantB ? '' : answers[i] || (ur && names[L]) || '');
  const card = items.map((L, i) => `${i + 1}: ${L}${said(L, i) ? ` (${said(L, i)})` : ''}`).join(' ');
  const rule = sound
    ? `the child says each letter's SOUND${ur ? ' (e.g. "بَ" for ب)' : ' (e.g. /b/ for b)'}; a letter NAME said instead of its sound is WRONG`
    : `the child says each letter's NAME${ur ? ' (e.g. الف، بے، جیم; "یے" alone is acceptable for ی and ے, "ہمزہ" for ء)' : ' (upper or lower case is the same letter)'}; a clear letter SOUND for that letter also counts`;
  return `A child in a Pakistani government school (grade ${grade}) is doing the timed ${ur ? 'Urdu' : 'English'} LETTER ${sound ? 'SOUND' : 'NAME'} task of an EGRA reading test ALONE on a phone, wearing headphones. ${one ? `The phone showed ${items.length} letters ONE AT A TIME, in this order, each for a few seconds,` : `The phone showed a card of ${items.length} letters, ${perRow} per row, read ${ur ? 'right to left' : 'left to right'} row by row,`} and recorded the child for up to 60 seconds. There is no adult in the clip; the phone's own voice may be faintly heard.${variantB ? ` ${LETTER_SOUNDS_BARE}` : ''}
Marking rules: ${rule}. A self-correction counts as correct. A letter said wrongly, or passed over while the child keeps going, is WRONG. Every position after the last letter the child reached is SKIPPED.${variantB ? ` ${LETTER_SOUNDS_NO_CHILD}` : ''}
${variantB ? 'The printed letters in order (position: letter):' : answers.length ? 'The printed letters in order (position: letter (what a correct child says)):' : `The printed card in reading order (position: letter${ur ? ' (its name)' : ''}):`}
${card}
For EVERY position 1-${items.length} return v = "c" (correct), "w" (wrong) or "s" (skipped / not reached), heard = what the child said for that letter ("" if skipped), and conf = your confidence 0-1 in that verdict. found = whether the clip contains the child saying letters from this card at all.
Return ONLY JSON: {"found": true, "last_attempted": <int>, "letters_correct": <int>, "items": [{"i": 1, "heard": "...", "v": "c|w|s", "conf": 0.9}, ...]}`;
}

// The familiar-word tasks' own prompt (the `wordsPrompt` switch; off, words use the story prompt). The phone shows the
// words ONE AT A TIME, so the card is a numbered word list (one word per line) and the model answers per position
// (LETTERS_SCHEMA). WORDS_ACCENT is the accent rule of the EGRA reading assessment.
const WORDS_SUBTASK = 'familiar_word_reading';
const WORDS_ACCENT = 'A local accent or regional pronunciation that keeps it the same word is correct (the accepted forms listed with each word count as that word); a change that makes a different word, or a letter name, is wrong.';
/** The words prompt. `accepts[k]` (an item's `accept` list, when the test file carries one) is shown beside its word as "(also: …)". */
function wordsPrompt({ grade, lang, items, accepts = [] }) {
  const also = (k) => (Array.isArray(accepts[k]) ? accepts[k].map((a) => String(a == null ? '' : a).trim()).filter(Boolean) : []);
  const card = items.map((w, k) => `${k + 1}: ${w}${also(k).length ? ` (also: ${also(k).join(', ')})` : ''}`).join('\n');
  return `A child in a Pakistani government school (grade ${grade}) is doing the timed ${lang === 'ur' ? 'Urdu' : 'English'} FAMILIAR WORDS task of an EGRA reading test on a phone, wearing headphones. The phone showed ${items.length} separate words ONE AT A TIME, in this order, each for a few seconds (a word list, not a story), and recorded the child reading each word aloud. The phone's own voice may be faintly heard; ignore it.
Marking rules: a word is correct if the child says that word. ${WORDS_ACCENT} A self-correction counts as correct. A different word, a sounded-out word never put together, or a word passed over while the child keeps going is WRONG. Every position after the last word the child reached is SKIPPED.
The printed words in order (position: word):
${card}
For EVERY position 1-${items.length} return v = "c" (correct), "w" (wrong) or "s" (skipped / not reached), heard = what the child said for that word ("" if skipped), and conf = your confidence 0-1.
Return ONLY JSON: {"found": true, "last_attempted": <int>, "letters_correct": <int>, "items": [{"i": 1, "heard": "...", "v": "c|w|s", "conf": 0.9}, ...]}`;
}

// The one sentence an Urdu questions prompt gains with the `noEchoUr` switch on (off, the prompt is unchanged)
const NO_ECHO_UR = 'A repetition of the question, or of the phone\'s own words, is not an answer: if that is all the child says, mark it NO_ANSWER.';
/** `noEcho` (the `noEchoUr` switch on) adds NO_ECHO_UR to an Urdu prompt; English is unchanged. */
function questionsPrompt({ lang, task, questions, passage, single, noEcho = false }) {
  const L = lang === 'ur' ? 'Urdu' : 'English';
  const what = task.subtask === 'phoneme_segmentation'
    ? 'says the separate SOUNDS of a word it heard (each sound on its own; the whole word is WRONG)'
    : task.kind === 'listen_questions' ? 'answers questions about a short story the phone read aloud to the child'
      : 'answers questions about a passage the child has just read on the phone';
  const ctx = passage ? `The ${task.kind === 'listen_questions' ? 'story the child heard' : 'passage'}:\n${passage}\n` : '';
  const list = questions.map((q, i) => `${i + 1}. [${q.id}] ${(q.prompt && q.prompt.text) || q.word || ''}\n   accept: ${(q.accept || []).join(' | ') || '-'}\n   reject: ${(q.reject || []).join(' | ') || '-'}\n   rubric: ${q.rubric || (q.phonemes ? `the sounds ${q.phonemes.join(' ')}` : '-')}`).join('\n');
  return `A child in a Pakistani government school (grade 1-5), alone with a phone and wearing headphones, ${what}, in an ${L} EGRA task. ${single ? 'The clip holds the child\'s answers to the questions below, in order.' : 'The clip holds the child\'s spoken answer to ONE question, the one listed.'} Judge the meaning, in any language or wording: CORRECT if it gives the right information, WRONG if it is incorrect or the child says they do not know, NO_ANSWER if nothing audible is said. Use each item's accepted and rejected answers and rubric.${noEcho && lang === 'ur' ? ` ${NO_ECHO_UR}` : ''}
${ctx}ITEMS:
${list}
Return ONLY JSON: {"questions":[{"id":"<id>","answer":"<the child's answer as heard>","verdict":"correct|wrong|no_answer","confidence":<0-1>}]}`;
}

const QUESTIONS_SCHEMA = {
  name: 'sa_questions',
  schema: {
    type: 'object', additionalProperties: false, required: ['questions'],
    properties: { questions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'answer', 'verdict', 'confidence'],
      properties: { id: { type: 'string' }, answer: { type: 'string' }, verdict: { type: 'string', enum: ['correct', 'wrong', 'no_answer'] }, confidence: { type: 'number' } } } } },
  },
};

// The one sentence the spoken-maths prompt gains with the `childOnlyAnswer` switch on (off, unchanged). An answer that
// follows an adult's SUPPORT ("louder", "next") keeps its credit; only a number another person said, or a change to
// it, is discounted, and the item is then marked from what the child said before.
const CHILD_ONLY = 'Mark only the child\'s own answer for each item (a self-correction by the child counts). Ignore every other speaker, adult or child: a number said by another person is never the child\'s answer, and a number the child repeats or changes to after another person has said it is not either; mark such an item from what the child said before the other person spoke ("w" if a different number, "s" if nothing). Other words from another person (instructions, encouragement) do not change the mark.';
/** `childOnly` (the `childOnlyAnswer` switch on) adds CHILD_ONLY after the phone's-voice sentence. */
function oralPrompt({ lang, task, items, one, childOnly = false }) {
  const what = /fluency/.test(task.subtask || '') ? 'quick sums, as many as it can in one minute'
    : /number_id/.test(task.subtask || '') ? 'the NAME of each number shown (e.g. "forty-five" / «پینتالیس» for 45)'
      : 'the answer to each sum shown, worked out in its head';
  const list = items.map((x, i) => `${i + 1}: shown "${x.show}" → correct answer ${x.answer}`).join('\n');
  return `A child in a Pakistani government school (grade 3-5), alone with a phone and wearing headphones, is doing an EGMA maths task: it says aloud ${what}. ${one ? 'The phone showed the items ONE AT A TIME, in this order.' : 'The phone showed the items in this order.'} The child may answer in Urdu, English or a mix (e.g. «انیس», "nineteen", "unees"); judge the NUMBER said. The phone's own voice may be faintly heard; ignore it.${childOnly ? ` ${CHILD_ONLY}` : ''}
Marking rules: "c" if the child's final answer for that item is the correct number (a self-correction counts), "w" if it says a different number or "I don't know", "s" if it never reached the item or said nothing for it.
ITEMS (position: what was shown → the correct answer):
${list}
For EVERY position 1-${items.length} return v = "c", "w" or "s", heard = the number the child said ("" if none), conf = your confidence 0-1.
Return ONLY JSON: {"found": true, "last_attempted": <int>, "letters_correct": <int>, "items": [{"i": 1, "heard": "...", "v": "c|w|s", "conf": 0.9}, ...]}`;
}

const VOICE_SCHEMA = {
  name: 'sa_second_voice',
  schema: {
    type: 'object', additionalProperties: false, required: ['second_voice', 'who', 'confidence'],
    properties: { second_voice: { type: 'boolean' }, who: { type: 'string', enum: ['adult', 'child', 'unsure', 'none'] }, confidence: { type: 'number' } },
  },
};
const VOICE_PROMPT = `This is a recording from a phone on which a child in a Pakistani government school (grade 1-5) is doing a reading or maths test, wearing headphones. The phone's own recorded voice (the app's narrator) may be faintly heard. Besides the child being tested and the phone's own voice, is ANOTHER PERSON clearly heard speaking in the clip: an adult (a teacher, a coach, a parent) or another child, e.g. saying the items, prompting, giving answers or talking to the child? Distant background chatter whose words cannot be made out, and noise, do not count.
Return ONLY JSON: {"second_voice": true|false, "who": "adult|child|unsure|none", "confidence": <0-1>}`;

// The reply is three fields, but a thinking model spends its budget reasoning first: at 200 tokens about half the
// checks ended before any JSON. The cap leaves room for that; the reply itself stays small.
const VOICE_MAX_TOKENS = 2000;

let LETTERS_SCHEMA_CACHE = null;
function LETTERS_SCHEMA() {
  if (!LETTERS_SCHEMA_CACHE) {
    const s = require('../scoring/task-prompts').LETTERS_SCHEMA; // eslint-disable-line global-require
    LETTERS_SCHEMA_CACHE = { ...s, name: 'sa_letters' };
  }
  return LETTERS_SCHEMA_CACHE;
}

module.exports = {
  lettersPrompt, wordsPrompt, questionsPrompt, oralPrompt,
  LETTER_SOUNDS_BARE, LETTER_SOUNDS_NO_CHILD, WORDS_SUBTASK, WORDS_ACCENT, NO_ECHO_UR, CHILD_ONLY,
  QUESTIONS_SCHEMA, LETTERS_SCHEMA, VOICE_SCHEMA, VOICE_PROMPT, VOICE_MAX_TOKENS,
};
