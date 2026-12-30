'use strict';

/**
 * What the letter, word-list and spoken-maths prompts share: the Urdu letter names shown beside each letter on a
 * letters card, and the shape of a per-position reply (one verdict for every item, in order).
 */

const UR_NAMES = {
  'ا': 'الف', 'آ': 'الف مد', 'ب': 'بے', 'پ': 'پے', 'ت': 'تے', 'ٹ': 'ٹے', 'ث': 'ثے', 'ج': 'جیم', 'چ': 'چے',
  'ح': 'حے (بڑی حے)', 'خ': 'خے', 'د': 'دال', 'ڈ': 'ڈال', 'ذ': 'ذال', 'ر': 'رے', 'ڑ': 'ڑے', 'ز': 'زے',
  'س': 'سین', 'ش': 'شین', 'ص': 'صاد', 'ض': 'ضاد', 'ط': 'طوئے', 'ظ': 'ظوئے', 'ع': 'عین', 'غ': 'غین',
  'ف': 'فے', 'ق': 'قاف', 'ک': 'کاف', 'گ': 'گاف', 'ل': 'لام', 'م': 'میم', 'ن': 'نون', 'ں': 'نون غنہ',
  'و': 'واؤ', 'ہ': 'ہے (چھوٹی ہے)', 'ء': 'ہمزہ', 'ی': 'چھوٹی یے', 'ے': 'بڑی یے', 'ؤ': 'واؤ ہمزہ', 'ئ': 'یے ہمزہ',
};

const itemSchema = (name, extra = {}, verdicts = ['c', 'w', 'n', 's']) => ({
  name,
  schema: {
    type: 'object', additionalProperties: false, required: ['found', ...Object.keys(extra), 'items'],
    properties: {
      found: { type: 'boolean' }, ...extra,
      items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'heard', 'v', 'conf'],
        properties: { i: { type: 'integer' }, heard: { type: 'string' }, v: { type: 'string', enum: verdicts }, conf: { type: 'number' } } } },
    },
  },
});

const LETTERS_SCHEMA = itemSchema('letters', { last_attempted: { type: 'integer' }, letters_correct: { type: 'integer' } });

module.exports = { UR_NAMES, itemSchema, LETTERS_SCHEMA };
