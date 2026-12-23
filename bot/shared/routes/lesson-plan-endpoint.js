/**
 * Lesson Plan Form — WhatsApp Flow data endpoint (POST /api/flows/lesson-plan).
 *
 * Serves the single LESSON_PLAN_FORM screen: on INIT (and BACK) it returns the
 * teacher's subjects, the grades, the translated copy and their saved subject
 * and grade. The form's own button completes the Flow, so the answers arrive
 * as the NFM reply (flow-response.handler.js), not here.
 */

const FlowEncryptionService = require('../services/flow-encryption.service');
const LessonPlanForm = require('../services/lesson-plan-form.service');
const { logToFile } = require('../utils/logger');

async function formScreen(flowToken) {
  const userId = LessonPlanForm.userIdFromToken(flowToken);
  const teacher = userId ? await LessonPlanForm.loadTeacher(userId) : null;
  if (!teacher) {
    logToFile('⚠️ Lesson plan form: unknown flow token', { hasToken: Boolean(flowToken) });
    return FlowEncryptionService.createErrorResponse('Please open the form again from the chat');
  }
  return { screen: LessonPlanForm.SCREEN, data: await LessonPlanForm.formData(teacher) };
}

/**
 * Handle a decrypted request from the lesson-plan Flow.
 *
 * @param {{ action: string, flow_token?: string, screen?: string }} request
 * @returns {Promise<object>}
 */
async function handleLessonPlanFlowRequest(request = {}) {
  const { action, flow_token: flowToken, screen } = request;
  logToFile('📝 Lesson plan form request', { action, screen, hasToken: Boolean(flowToken) });

  if (action === 'ping') return FlowEncryptionService.handlePing();
  if (['INIT', 'init', 'BACK', 'data_exchange'].includes(action)) {
    try {
      return await formScreen(flowToken);
    } catch (error) {
      logToFile('❌ Lesson plan form: could not build the screen', { error: error.message });
      return FlowEncryptionService.createErrorResponse('Something went wrong. Please try again.');
    }
  }

  logToFile('⚠️ Lesson plan form: unknown action', { action });
  return FlowEncryptionService.createErrorResponse('Unknown action');
}

module.exports = { handleLessonPlanFlowRequest };
