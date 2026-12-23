/**
 * Lesson Plan Form — the WhatsApp Flow a teacher fills in to ask for a lesson
 * plan (subject, grade, topic, extra details), instead of typing
 * "Fractions, grade 4".
 *
 * Presence-gated: LESSON_PLAN_FLOW_ID set and a channel that draws native
 * Flows (Meta). Everywhere else the menu keeps the typed prompt. The typed
 * path stays live while the form is open (the awaiting-topic state is still
 * set), so a teacher who types instead of tapping still gets a plan.
 *
 * The form's heading, intro, field labels, hints, button and dropdown titles
 * are translated into the teacher's chosen language through the outbound
 * language guard (the Flow JSON reads every one of them from data).
 *
 * Flow: docs/flows/lesson-plan-request-flow.json, endpoint /api/flows/lesson-plan
 * (lesson-plan-endpoint.js serves INIT), completion in flow-response.handler.js.
 */

const { logToFile } = require('../utils/logger');
const { GRADES_DROPDOWN, subjectsForCountry } = require('../config/registration-data');
const { nativeFlowIdFor } = require('./messaging/channel-capabilities');

const FLOW_TOKEN_PREFIX = 'lpform_';
const SCREEN = 'LESSON_PLAN_FORM';
const TRANSLATE_TIMEOUT_MS = 4000; // Meta gives an endpoint about 10 seconds
const OPTION_TITLE_MAX = 30; // Dropdown option title limit
const TEXT_MAX = 80; // heading limit; the intro is kept short too

const HEADING = 'Plan a lesson';
// Field labels, hints and the button; WhatsApp caps a field label at 20
// characters, a hint at 80 and the button at 35. "Lesson topic", not "Topic":
// Hindi renders both Subject and Topic as विषय, leaving two identical labels.
const LABELS = Object.freeze({
  subject_label: 'Subject', grade_label: 'Class', topic_label: 'Lesson topic', details_label: 'Anything else',
});
const HINTS = Object.freeze({
  topic_hint: 'For example: Fractions', details_hint: 'A learning goal, class size or materials',
});
const BUTTON = 'Create lesson plan';
const LABEL_MAX = 20;
const HINT_MAX = 80;
const BUTTON_MAX = 35;
const INTRO = 'Pick the subject and grade, and tell me the topic. Your plan arrives in about 2 minutes.';

// Lazy: these pull in large graphs (DB client, the language guard's LLM client).
const supabase = () => require('../config/supabase');
const languageGuard = () => require('./messaging/outbound-language-guard');
const messaging = () => require('./whatsapp.service');

/** @returns {string} the flow token that carries the teacher's id */
function flowTokenFor(userId) {
  return `${FLOW_TOKEN_PREFIX}${userId}`;
}

/** @returns {string|null} the teacher id inside a lesson-plan flow token */
function userIdFromToken(token) {
  const value = String(token || '');
  if (!value.startsWith(FLOW_TOKEN_PREFIX)) return null;
  return value.slice(FLOW_TOKEN_PREFIX.length) || null;
}

/** @returns {string} the Flow id to open for `to`, or '' to keep the typed prompt */
function formFlowIdFor(to) {
  return nativeFlowIdFor(to, process.env.LESSON_PLAN_FLOW_ID);
}

async function loadTeacher(userId) {
  const { data, error } = await supabase()
    .from('users')
    .select('id, phone_number, preferred_language, language_locked, country, grades_taught, subjects_taught')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

/** Everything a saved grades/subjects value might be: an array, JSON text, or comma text. */
function savedValues(value) {
  if (Array.isArray(value)) return value.map(String);
  const text = String(value || '').trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch (_) { /* plain text */ }
  return text.replace(/[{}"]/g, '').split(',').map((v) => v.trim()).filter(Boolean);
}

/** The first saved value that is one of the dropdown's ids, or null. */
function firstKnown(saved, options) {
  const ids = new Set(options.map((o) => o.id));
  return savedValues(saved).find((v) => ids.has(v)) || null;
}

function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A set of English strings in the teacher's language, each capped (unchanged on failure or timeout). */
async function translateSet(to, strings, max) {
  const keys = Object.keys(strings);
  const english = keys.map((k) => strings[k]);
  const translated = await withTimeout(
    languageGuard().translateLabelsFor(to, english, max), TRANSLATE_TIMEOUT_MS, english,
  );
  return Object.fromEntries(keys.map((k, i) => [k, String(translated[i] || strings[k]).slice(0, max)]));
}

/** Option titles in the teacher's language (unchanged on any failure or timeout). */
async function translateOptions(to, options) {
  const titles = options.map((o) => o.title);
  const translated = await withTimeout(
    languageGuard().translateLabelsFor(to, titles, OPTION_TITLE_MAX), TRANSLATE_TIMEOUT_MS, titles,
  );
  return options.map((o, i) => ({ id: o.id, title: translated[i] || o.title }));
}

/**
 * The form's data for a teacher: translated copy, their country's subjects,
 * the grades, and their saved subject and grade pre-selected.
 *
 * @param {object} teacher - users row (see loadTeacher)
 * @returns {Promise<object>}
 */
async function formData(teacher) {
  const to = teacher?.phone_number || '';
  const subjects = subjectsForCountry(teacher?.country);
  const [copy, labels, hints, button, subjectOptions, gradeOptions] = await Promise.all([
    withTimeout(languageGuard().translateLabelsFor(to, [HEADING, INTRO], TEXT_MAX * 2), TRANSLATE_TIMEOUT_MS, [HEADING, INTRO]),
    translateSet(to, LABELS, LABEL_MAX),
    translateSet(to, HINTS, HINT_MAX),
    translateSet(to, { button: BUTTON }, BUTTON_MAX),
    translateOptions(to, subjects),
    translateOptions(to, GRADES_DROPDOWN),
  ]);

  const data = {
    heading: String(copy[0] || HEADING).slice(0, TEXT_MAX),
    intro: copy[1] || INTRO,
    ...labels,
    ...hints,
    ...button,
    subjects: subjectOptions,
    grades: gradeOptions,
  };
  const subject = firstKnown(teacher?.subjects_taught, subjects);
  const grade = firstKnown(teacher?.grades_taught, GRADES_DROPDOWN);
  if (subject) data.init_subject = subject;
  if (grade) data.init_grade = grade;
  return data;
}

/**
 * The request the lesson-plan pipeline reads, built from the form in English
 * (the same shape a typed "Fractions, grade 4" carries, with every part named).
 *
 * @param {{ subject?: string, grade?: string, topic?: string, details?: string }} answers
 * @param {string} [country] - The teacher's country, for the subject titles
 * @returns {string}
 */
function requestText(answers = {}, country) {
  const titleOf = (options, id) => (options.find((o) => o.id === id) || {}).title || String(id || '').trim();
  const parts = [`Topic: ${String(answers.topic || '').trim()}`];
  if (answers.subject) parts.push(`Subject: ${titleOf(subjectsForCountry(country), answers.subject)}`);
  if (answers.grade) parts.push(`Grade: ${titleOf(GRADES_DROPDOWN, answers.grade)}`);
  const details = String(answers.details || '').trim();
  if (details) parts.push(`Details: ${details}`);
  return `${parts.join('. ')}.`;
}

/**
 * Open the form for a teacher. Returns false (caller keeps the typed prompt)
 * when no Flow is configured for this channel or the send fails.
 *
 * @param {string} from - The teacher's channel identifier
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
async function sendForm(from, userId) {
  const flowId = formFlowIdFor(from);
  if (!flowId || !userId) return false;
  try {
    // Warm the translations the endpoint's INIT will ask for (same process, cached).
    loadTeacher(userId).then((teacher) => teacher && formData(teacher)).catch(() => {});
    const sent = await messaging().sendFlow(from, {
      flowId,
      flowToken: flowTokenFor(userId),
      header: '📝 Lesson plan',
      body: 'Tap below to fill in the subject, grade and topic. You can also just type them here.',
      buttonText: 'Open form',
    });
    logToFile(sent ? '📝 Lesson plan form sent' : '⚠️ Lesson plan form send failed', { userId });
    return sent === true;
  } catch (error) {
    logToFile('⚠️ Lesson plan form send threw; keeping the typed prompt', { userId, error: error.message });
    return false;
  }
}

module.exports = {
  SCREEN,
  flowTokenFor,
  userIdFromToken,
  formFlowIdFor,
  loadTeacher,
  formData,
  requestText,
  sendForm,
  _internal: { savedValues, firstKnown },
};
