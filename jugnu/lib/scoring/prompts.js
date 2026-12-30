'use strict';

/**
 * The story prompt: the one a recording of a child reading a printed text aloud is marked with, word by word. It is
 * also used for a word list when the `wordsPrompt` switch is off.
 *
 * STORY is kept word for word as it was measured against people's marks; changing a word of it means measuring again.
 * The child is "the child". No prompt ever carries a name: the inputs are the printed text and the audio only.
 */

const LANG_NAME = { urdu: 'Urdu', english: 'English', maths: 'Urdu' };

const STORY = ({ lang, tokens }) => `A child in a Pakistani government school (grade 1-5) is reading aloud from a printed ${LANG_NAME[lang] || lang} text for 60 seconds. The exact printed text, word by word, is:
${tokens.map((w, i) => `${i + 1}:${w}`).join(' ')}
Judge every word of the printed text in order. For each word say whether the child read it CORRECTLY (an acceptable pronunciation of that word), read it WRONG (said a different word or a mispronunciation that changes the word), or SKIPPED it (never attempted, including everything after the child stopped). Self-corrections count as correct. Do not invent words the child did not say. Return ONLY JSON:
{"words":[{"i":1,"w":"<word>","v":"correct|wrong|skipped"}, ...], "words_correct": <int>, "words_attempted": <int>, "notes":"<one line>"}`;

/**
 * STORY's reply, as a strict schema. For a child who barely reads, nearly every entry is "skipped", and in that long
 * run of identical objects a model can drop a key ({"i":4,"early","v":"skipped"}), which no JSON repair can mend. Sent
 * as the response format, the schema holds the reply to the shape STORY already asks for; the prompt is unchanged.
 */
const STORY_SCHEMA = {
  name: 'story_marks',
  schema: {
    type: 'object', additionalProperties: false, required: ['words', 'words_correct', 'words_attempted', 'notes'],
    properties: {
      words: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'w', 'v'],
        properties: { i: { type: 'integer' }, w: { type: 'string' }, v: { type: 'string', enum: ['correct', 'wrong', 'skipped'] } } } },
      words_correct: { type: 'integer' }, words_attempted: { type: 'integer' }, notes: { type: 'string' },
    },
  },
};

module.exports = { STORY, STORY_SCHEMA, LANG_NAME };
