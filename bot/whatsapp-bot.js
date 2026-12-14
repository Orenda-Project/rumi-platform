// Structured logging - must be first to capture all console.log calls
const { generateCorrelationId, runWithCorrelation } = require('./shared/utils/structured-logger');

// Anchored to the repo root rather than the working directory: `cd bot && npm
// start` otherwise looked for bot/.env, found nothing, and the bot aborted with
// "Missing REQUIRED env var(s)" on a fully configured deployment.
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const express = require('express');
const fs = require('fs');

// Import Services
const WhatsAppService = require('./shared/services/whatsapp.service');
const SessionService = require('./shared/services/session.service');
const InboundRateLimit = require('./shared/services/limits/inbound-rate-limit');
const DailyCaps = require('./shared/services/limits/daily-caps');
const ModelBudget = require('./shared/services/limits/model-budget');
const OpenAIService = require('./shared/services/openai.service');
const CoachingService = require('./shared/services/coaching-orchestrator.service');
const PortalInviteService = require('./shared/services/portal-invite.service');
const ReadingAssessmentService = require('./shared/services/reading-assessment.service');

// Import Handlers
const { handleTextMessage } = require('./shared/handlers/text-message.handler');
const { handleVoiceMessage } = require('./shared/handlers/voice-message.handler');
const { handleImageMessage } = require('./shared/handlers/image-message.handler');
const ExamCheckerHandler = require('./shared/handlers/exam-checker.handler');
const { routeTestPaperSelection, routeTestPaperDocument } = require('./shared/handlers/testpaper-trigger');

// Import Utils
const { logToFile, LOGS_DIR } = require('./shared/utils/logger');
const validators = require('./shared/utils/validators');
const constants = require('./shared/utils/constants');
const { setUserLanguage, setLanguageLock } = require('./shared/utils/language-cache');
const { isAutoDetectEnabled } = require('./shared/config/language-policy');
const { getUserLanguageRegion } = require('./shared/utils/region');
const RegisterLanguageGate = require('./shared/services/register-language-gate.service');
const OutboundLanguage = require('./shared/services/messaging/outbound-language-guard');

// Import Database helpers
const { getOrCreateUser, getOrCreateUserByChannel, trackChatStart } = require('./shared/database/bot-helpers');
const supabase = require('./shared/config/supabase');

// Import Routes (Flow encryption endpoints)
const flowEndpointRoutes = require('./shared/routes/flow-endpoint.routes');
const PortalInternalEndpoint = require('./shared/routes/portal-internal-endpoint');

// Import Ingress Gateway (Strangler Fig)
const { createSlackRouter, createWhatsAppRouter, captureRawBody } = require('./gateway');
const { createQueueDispatch } = require('./gateway/webhook.routes');

// Maps an additive-channel identifier ("slack:U…", "mtx:1555…") to the
// (channel, channelUserId) pair user_channels expects, or null for a bare
// WhatsApp phone number. Lives in channel-registry so it can be unit-tested
// without booting this file.
const { resolveChannelIdentity, driverForIdentifier } = require('./shared/services/messaging/channel-registry');
const { normalizeCommand } = require('./shared/services/messaging/command-words');
const { nativeFlowIdFor } = require('./shared/services/messaging/channel-capabilities');

// Create Express app
const app = express();

// Slack Ingestion Gateway (Strangler Fig)
// Encapsulates raw body capture & HMAC signature verification.
// Mounted BEFORE global express.json() to guarantee wire-byte fidelity.
// Note: handleWebhookPost is a hoisted function declaration, safely referenced here at require-time.
app.use('/api/slack', createSlackRouter({ dispatch: handleWebhookPost }));

// Keep the raw bytes: the WhatsApp router (mounted below) checks Meta's
// signature over exactly what Meta sent, and this parser runs before it.
app.use(express.json({ verify: captureRawBody }));

// Mount routes (Flow encryption endpoints)
app.use('/api/flows', flowEndpointRoutes);

// Operator console at /console — a web view of what `rumi status`, `rumi doctor`
// and `.env` already hold, for the people running Rumi who do not want a
// terminal. Mounted HERE deliberately: after express.json() so its POST bodies
// parse, and after the /api/slack raw-body mount above so Slack's HMAC over the
// exact wire bytes is untouched.
//
// It authenticates itself and only under its own paths, so `/`, `/health` and
// the Meta webhook keep behaving exactly as before — which matters because
// bot/railway.json points its health check at `/`.
//
// The same console also runs standalone (`rumi console`), because this process
// exits at require time when Supabase credentials are wrong — see
// bot/console/server.js.
const consoleMount = (() => {
  try {
    return require('./console').mountConsole(app, {
      bind: process.env.CONSOLE_BIND || (process.env.PORT ? '0.0.0.0' : '127.0.0.1'),
    });
  } catch (err) {
    // A broken console must never stop the bot from answering teachers.
    console.error(`Operator console failed to mount: ${err.message}`);
    return null;
  }
})();

// Feature switches an operator set from the console (or by hand in .env). Loaded
// once here so the gate is warm before the first message arrives; the console
// updates the same cache in-process when a switch is flipped.
require('./shared/config/feature-availability').overrides.load(process.env);

// Create temp directory if it doesn't exist
if (!fs.existsSync(constants.TEMP_DIR)) {
  fs.mkdirSync(constants.TEMP_DIR, { recursive: true });
}

/**
 * Handle broadcast status webhooks (delivered/read notifications)
 * Updates broadcast_messages table with delivery status for tracking
 * @param {Array} statuses - Array of status objects from webhook
 */
async function handleBroadcastStatusWebhook(statuses) {
  for (const status of statuses) {
    try {
      const messageWamid = status.id;
      const newStatus = status.status; // 'sent', 'delivered', 'read', 'failed'
      const timestamp = status.timestamp ? new Date(parseInt(status.timestamp) * 1000).toISOString() : new Date().toISOString();

      // Log failed message statuses with error details
      // Error 131042 (payment issue), 131049 (frequency cap), etc. come here
      if (newStatus === 'failed') {
        const errorCode = status.errors?.[0]?.code || 'unknown';
        const errorTitle = status.errors?.[0]?.title || 'Unknown error';
        const errorMessage = status.errors?.[0]?.message || '';
        logToFile('❌ MESSAGE DELIVERY FAILED', {
          messageWamid,
          errorCode,
          errorTitle,
          errorMessage,
          recipientId: status.recipient_id,
          timestamp,
          fullErrors: status.errors
        });
        // Don't continue - let it fall through to potentially update broadcast_messages if needed
      }

      // Only track delivered and read statuses for broadcasts (not sent/failed)
      if (!['delivered', 'read', 'failed'].includes(newStatus)) {
        continue;
      }

      logToFile('📬 Broadcast status update received', {
        messageWamid,
        status: newStatus,
        timestamp
      });

      // Find the broadcast message by message_id (WhatsApp wamid) and update its status
      const { data: broadcastMessage, error: findError } = await supabase
        .from('broadcast_messages')
        .select('id, broadcast_id, status')
        .eq('message_id', messageWamid)
        .single();

      if (findError || !broadcastMessage) {
        // Not a broadcast message - this is normal for regular messages
        continue;
      }

      // Only update if new status is "higher" than current
      // Status progression: pending → sent → delivered → read
      const statusOrder = { 'pending': 0, 'sent': 1, 'delivered': 2, 'read': 3, 'failed': -1 };
      if (statusOrder[newStatus] <= statusOrder[broadcastMessage.status]) {
        continue; // Don't downgrade status
      }

      // Update the broadcast message status
      const updateFields = { status: newStatus };
      if (newStatus === 'delivered') {
        updateFields.delivered_at = timestamp;
      } else if (newStatus === 'read') {
        updateFields.read_at = timestamp;
      }

      const { error: updateError } = await supabase
        .from('broadcast_messages')
        .update(updateFields)
        .eq('id', broadcastMessage.id);

      if (updateError) {
        logToFile('❌ Failed to update broadcast message status', {
          error: updateError.message,
          messageId: broadcastMessage.id
        });
        continue;
      }

      // Update the count in broadcast_logs using RPC function
      if (newStatus === 'delivered') {
        await supabase.rpc('increment_broadcast_count', {
          p_broadcast_id: broadcastMessage.broadcast_id,
          p_column_name: 'delivered_count'
        });
      } else if (newStatus === 'read') {
        await supabase.rpc('increment_broadcast_count', {
          p_broadcast_id: broadcastMessage.broadcast_id,
          p_column_name: 'read_count'
        });
      }

      logToFile('✅ Broadcast message status updated', {
        messageId: broadcastMessage.id,
        broadcastId: broadcastMessage.broadcast_id,
        newStatus
      });
    } catch (error) {
      logToFile('❌ Error processing broadcast status', {
        error: error.message,
        status
      });
    }
  }
}

/**
 * Track when a user replies after receiving a broadcast
 * Updates broadcast_messages.replied_at and increments replied_count
 * @param {string} userId - User UUID
 */
async function trackBroadcastReply(userId) {
  try {
    // Find any broadcast messages for this user that:
    // 1. Were sent/delivered/read (not pending or failed)
    // 2. Haven't been marked as replied yet
    // 3. Were sent in the last 7 days (reasonable engagement window)
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const { data: unrepliedMessages, error: findError } = await supabase
      .from('broadcast_messages')
      .select('id, broadcast_id')
      .eq('user_id', userId)
      .in('status', ['sent', 'delivered', 'read'])
      .is('replied_at', null)
      .gte('sent_at', sevenDaysAgo)
      .limit(10); // Cap to prevent large updates

    if (findError || !unrepliedMessages || unrepliedMessages.length === 0) {
      return; // No unreplied broadcasts to track
    }

    logToFile('📬 User replied after broadcast', {
      userId,
      unrepliedCount: unrepliedMessages.length
    });

    // Mark all as replied
    const messageIds = unrepliedMessages.map(m => m.id);
    const { error: updateError } = await supabase
      .from('broadcast_messages')
      .update({ replied_at: new Date().toISOString() })
      .in('id', messageIds);

    if (updateError) {
      logToFile('❌ Failed to update broadcast replied_at', {
        error: updateError.message,
        messageIds
      });
      return;
    }

    // Increment replied_count for each unique broadcast
    const broadcastIds = [...new Set(unrepliedMessages.map(m => m.broadcast_id))];
    for (const broadcastId of broadcastIds) {
      // Use RPC function to increment replied_count
      await supabase.rpc('increment_replied_count', { p_broadcast_id: broadcastId });
    }

    logToFile('✅ Broadcast reply tracked', {
      userId,
      messagesUpdated: messageIds.length,
      broadcastsUpdated: broadcastIds.length
    });
  } catch (error) {
    logToFile('❌ Error in trackBroadcastReply', {
      error: error.message,
      userId
    });
  }
}

// WhatsApp Ingestion Gateway (Strangler Fig)
// Handles GET verification handshake and POST incoming message ingestion.
// encapsulateIngress is off: dedup, the inbound limits and the reaction/typing
// indicator stay in handleWebhookPost, where the limits must run before the
// reaction is sent.
// GATEWAY_QUEUE_MODE=true: the gateway acks Meta at once and queues the message
// instead; bot/workers/inbound-message.worker.js runs handleWebhookPost on it.
app.use('/webhook', createWhatsAppRouter({
  dispatch: process.env.GATEWAY_QUEUE_MODE === 'true' ? createQueueDispatch() : handleWebhookPost,
  handleBroadcastStatus: handleBroadcastStatusWebhook,
  encapsulateIngress: false,
}));

/**
 * Webhook endpoint to receive messages (POST).
 *
 * Extracted to a named function (rather than an inline arrow passed straight
 * to app.post) so it can ALSO be invoked directly with a synthetic
 * Express-shaped {req, res} pair — which is exactly what
 * shared/services/messaging/inbound/baileys-socket.adapter.js does for
 * Baileys-sourced messages, translated into this same Meta webhook shape.
 * Zero behavior change from the previous inline handler; see
 * wireBaileysInboundIfSelected() below for where the Baileys path plugs in.
 */
const sendText = (to, text) => WhatsAppService.sendMessage(to, text);

/**
 * Is this message a step toward registering, which the daily message cap lets
 * through? "register" (slash or bare: on Matrix the slash cannot be typed),
 * and the reply to a pending name question. On Matrix that question is also
 * offered unasked and may be ignored while the person keeps chatting, so
 * there only a reply that reads as the name, or turns the offer down, counts;
 * a pending flag alone would lift the cap for good.
 */
async function isFinishingRegistration(user, from, messageBody) {
  const text = String(messageBody || '').trim();
  if (/^\/register\b/i.test(normalizeCommand(text, from))) return true;
  if (user.registration_pending_name !== true) return false;
  if (driverForIdentifier(from) !== 'matrix') return true;
  // Lazy: the registration service pulls in the messaging facade, which this
  // file wires up first.
  const FeatureRegistrationService = require('./shared/services/feature-registration.service');
  return FeatureRegistrationService.isDeclineReply(text)
    || await FeatureRegistrationService.readsAsNameReply(user.id, text);
}

async function handleWebhookPost(req, res) {
  // A branch that is done early (`return` out of the list_reply routes) must
  // still answer Meta, or the request hangs until it times out and Meta
  // re-delivers. `headersSent` makes this idempotent, so the existing acks
  // can stay where they are.
  const ack = () => { if (!res.headersSent) res.status(200).send('EVENT_RECEIVED'); };
  // Generate correlation ID for tracing this request across all logs
  const correlationId = generateCorrelationId();

  // Who hears "busy" if the model budget runs out while this message is
  // handled (limits/model-budget.js): known once the message is validated.
  let sender = null;
  let senderLang = null;

  // Wrap the entire request processing with correlation context
  // All console.log calls inside will automatically include correlationId
  await runWithCorrelation(correlationId, () => ModelBudget.guard(() => sender, async () => {
    logToFile('=== INCOMING WEBHOOK ===', { correlationId });

    // Issue #58 FIX: Add button payload diagnostic logging
    // Helps debug why some button clicks aren't being processed
    const webhookValue = req.body.entry?.[0]?.changes?.[0]?.value;
    logToFile('Webhook diagnostic', {
      correlationId,
      hasMessages: !!webhookValue?.messages,
      hasStatuses: !!webhookValue?.statuses,
      messageType: webhookValue?.messages?.[0]?.type,
      buttonPayload: webhookValue?.messages?.[0]?.button?.payload,
      interactiveType: webhookValue?.messages?.[0]?.interactive?.type,
      interactiveId: webhookValue?.messages?.[0]?.interactive?.list_reply?.id ||
                     webhookValue?.messages?.[0]?.interactive?.button_reply?.id
    });

    try {
      // Check for status webhooks first (delivered/read notifications)
      // Used for broadcast delivery tracking
      const statusValidation = validators.validateWebhookStatus(req);
      if (statusValidation) {
        await handleBroadcastStatusWebhook(statusValidation.statuses);
        res.status(200).send('EVENT_RECEIVED');
        return;
      }

      // Validate webhook structure
      const validation = validators.validateWebhookMessage(req);

    if (!validation) {
      res.status(200).send('EVENT_RECEIVED');
      return;
    }

    const { entry, message, from, messageBody, messageType, messageTimestamp, phoneNumberId } = validation;

    // Skip webhooks for other phone numbers (prevents cross-WABA processing)
    if (!validators.isOurPhoneNumber(phoneNumberId)) {
      res.status(200).send('EVENT_RECEIVED');
      return;
    }

    // Skip test webhooks
    if (validators.isTestWebhook(entry)) {
      res.status(200).send('EVENT_RECEIVED');
      return;
    }

    logToFile(`Message received from ${from}`, {
      messageType: messageType,
      messageId: message.id,
      timestamp: messageTimestamp,
      hasText: !!message.text,
      hasAudio: !!message.audio,
      hasVoice: !!message.voice,
      fullMessage: message
    });

    // Skip test phone numbers
    if (validators.isTestPhoneNumber(from)) {
      res.status(200).send('EVENT_RECEIVED');
      return;
    }

    // Check message timestamp (24-hour window)
    if (!validators.isWithin24Hours(messageTimestamp, from)) {
      res.status(200).send('EVENT_RECEIVED');
      return;
    }

    // Check if already processed (Redis-backed duplicate detection)
    const alreadyProcessed = req.__skipDuplicateCheck ? false : await SessionService.isProcessed(message.id);
    if (alreadyProcessed) {
      logToFile('⚠️  Duplicate message detected and skipped', {
        messageId: message.id,
        from,
        timestamp: messageTimestamp
      });
      res.status(200).send('EVENT_RECEIVED');
      return;
    }

    // Mark as processed
    if (!req.__skipDuplicateCheck) {
      await SessionService.markAsProcessed(message.id);
    }

    // Public-deployment limits (shared/services/limits/), before the user
    // lookup and before anything can reach a model. A sender over the
    // per-minute rate hears "slow down" once per window, then nothing; while
    // the model budget is out every sender hears "busy" once, then nothing.
    const rate = await InboundRateLimit.admit(from, { kind: InboundRateLimit.kindOf(messageType) });
    if (!rate.allowed) {
      logToFile('🚦 Inbound rate limit: message dropped', { from, type: messageType, count: rate.count, limit: rate.limit, notified: rate.notify });
      if (rate.notify) await WhatsAppService.sendMessage(from, InboundRateLimit.slowDownMessage());
      ack();
      return;
    }
    if (await ModelBudget.isTripped()) {
      logToFile('💸 Model budget exhausted: message not handled', { from });
      await ModelBudget.tellBusy(from, null, sendText);
      ack();
      return;
    }
    sender = from;

    logToFile('✅ Message accepted for processing', {
      messageId: message.id,
      from,
      type: messageType
    });

    // Send appropriate reaction based on whether this is user's first message
    const emoji = SessionService.getReactionEmoji(from);
    await WhatsAppService.sendReaction(from, message.id, emoji);

    // Show typing indicator
    await WhatsAppService.showTypingIndicator(from, message.id);

    // Get or create user in database — a bare phone number goes through the
    // untouched legacy path; a prefixed additive-channel identifier
    // (e.g. "slack:U0123ABC") resolves through the multi-homed path instead.
    let user = null;
    try {
      const channelIdentity = resolveChannelIdentity(from);
      user = channelIdentity
        ? await getOrCreateUserByChannel(channelIdentity.channel, channelIdentity.channelUserId, { replyIdentifier: from })
        : await getOrCreateUser(from);
      logToFile('User retrieved/created', { userId: user.id, phoneNumber: from });
    } catch (error) {
      logToFile('⚠️ Error with database user operation', { error: error.message });
      // Continue without database - bot will still work
    }
    senderLang = (user && user.preferred_language) || null;

    // Today's message allowance for this account's tier (limits/daily-caps.js;
    // no cap unless the operator set one). Told once, then quiet until the
    // next school day. Finishing registration stays possible: register (with
    // or without its slash) and the name reply it asks for are never capped.
    const finishingRegistration = user && await isFinishingRegistration(user, from, messageBody);
    if (user && !finishingRegistration) {
      const daily = await DailyCaps.claim(user, 'message');
      if (!daily.allowed) {
        logToFile('🚧 Daily message cap reached: message dropped', { userId: user.id, tier: daily.tier, limit: daily.limit, notified: daily.first });
        if (daily.first) await WhatsAppService.sendMessage(from, DailyCaps.capMessage('message', daily));
        ack();
        return;
      }
    }

    // Track chat start for funnel analysis (for all message types)
    if (user) {
      try {
        // For text messages, pass the messageBody to extract session_id
        // For voice/audio messages, pass empty string (no session_id possible)
        const trackingMessage = messageType === 'text' ? messageBody : '';
        await trackChatStart(user, from, trackingMessage);
      } catch (error) {
        logToFile('⚠️ Error with funnel tracking', { error: error.message });
        // Continue - tracking failure shouldn't break bot
      }

      // Track broadcast reply engagement (non-blocking)
      trackBroadcastReply(user.id).catch(err => {
        logToFile('⚠️ Error tracking broadcast reply', { error: err.message });
      });
    }

    // Route to appropriate handler based on message type
    if (messageType === 'text' && messageBody) {
      // Lesson quiz: a typed number (or name) answering the numbered language
      // ask, the fallback when a channel refused its buttons and its list.
      // Meta's inbound text is never matched against pending menus, so it is
      // asked here first; with the lesson quiz off it reads nothing, and a
      // failure never costs the message.
      let answeredAsk = false;
      try {
        const TranscriptQuizOffer = require('./shared/services/quiz/transcript-quiz-offer.service');
        answeredAsk = await TranscriptQuizOffer.handleTypedLanguageChoice(from, messageBody, user);
      } catch (askErr) {
        logToFile('⚠️ lesson quiz: typed language answer check failed', { error: askErr.message });
      }
      if (!answeredAsk) await handleTextMessage(message, from, messageBody, user);
    } else if (messageType === 'audio' || messageType === 'voice') {
      await handleVoiceMessage(message, from, user);
    } else if (messageType === 'image' && message.image) {
      // Handle image messages for multimodal vision analysis
      await handleImageMessage(message, from, user);
    } else if (messageType === 'document' && message.document) {
      // Handle document uploads (lesson plans for coaching)
      await handleDocumentMessage(message, from, user);
    } else if (messageType === 'interactive' && message.interactive?.type === 'button_reply') {
      // Handle interactive button responses
      const buttonId = message.interactive.button_reply.id;
      logToFile('📱 Interactive button clicked', { buttonId, from });

      // Observe taps (capture ack, cancel, debrief, report …) — one dispatcher,
      // ahead of every other branch so no other feature can claim an observe id.
      if (buttonId.startsWith('observe_')) {
        const { handleObserveInteractive } = require('./shared/handlers/observe-interactive.handler');
        if (await handleObserveInteractive(user, from, buttonId)) return;
      }

      // Home-screen buttons (home_lesson_plan / home_coaching / home_more), sent
      // after registration and after a finished feature (onboarding.service.js).
      if (buttonId.startsWith('home_')) {
        const Onboarding = require('./shared/services/onboarding.service');
        if (await Onboarding.handleHomeButton(user, from, buttonId)) {
          ack();
          return;
        }
      }

      // Classroom-photo question (photo_yes_/photo_no_/photo_more_/photo_done_):
      // "No"/"Done" move the coaching session on to the lesson-plan step.
      const { handleCoachingFlowButton } = require('./shared/services/coaching/coaching-flow-buttons');
      if (await handleCoachingFlowButton(buttonId, from, user)) return;
      // Test papers (tp_ ids): Edit / New paper / My papers after a delivery.
      // Acknowledged before returning: Meta retries a webhook it gets no 200 for.
      if (await routeTestPaperSelection({ user, from, id: buttonId })) {
        res.status(200).send('EVENT_RECEIVED');
        return;
      }

      // Coaching confirmation buttons
      if (buttonId.startsWith('coaching_confirm_')) {
        const sessionId = buttonId.replace('coaching_confirm_', '');
        await CoachingService.handleConfirmation(sessionId, from, true);
      } else if (buttonId.startsWith('coaching_cancel_')) {
        const sessionId = buttonId.replace('coaching_cancel_', '');
        await CoachingService.handleConfirmation(sessionId, from, false);
      }
      // Lesson plan buttons
      else if (buttonId.startsWith('lessonplan_yes_')) {
        const sessionId = buttonId.replace('lessonplan_yes_', '');
        await CoachingService.handleLessonPlanResponse(sessionId, from, true);
      } else if (buttonId.startsWith('lessonplan_no_')) {
        const sessionId = buttonId.replace('lessonplan_no_', '');
        await CoachingService.handleLessonPlanResponse(sessionId, from, false);
      }
      // Stale session reminder buttons - Continue coaching
      else if (buttonId.startsWith('coaching_continue_')) {
        const sessionId = buttonId.replace('coaching_continue_', '');
        logToFile('🔄 User clicked Continue on stale session reminder', { sessionId, from });

        // Fetch session to determine where to resume
        const { data: session } = await supabase
          .from('coaching_sessions')
          .select('conversation_state, transcript_text, analysis_data')
          .eq('id', sessionId)
          .single();

        if (session) {
          const questionsAnswered = session.conversation_state?.questions_answered || 0;
          const nextQuestionNumber = questionsAnswered + 1;

          logToFile('📊 Resuming coaching session', {
            sessionId,
            questionsAnswered,
            nextQuestionNumber
          });

          if (nextQuestionNumber > 3) {
            // All questions already answered, go to report
            const CoachingJobQueueService = require('./shared/services/coaching/coaching-job-queue.service');
            await CoachingJobQueueService.queueReport(sessionId, { from });
            await WhatsAppService.sendMessage(from,
              "Great! All your reflections are recorded. Generating your coaching report now..."
            );
          } else {
            // Resume reflective conversation from next question
            const ReflectiveConversationService = require('./shared/services/coaching/reflective-conversation.service');
            await ReflectiveConversationService.conductReflectiveConversation(
              sessionId,
              from,
              nextQuestionNumber
            );

            // Clear reminder_sent_at since user re-engaged
            await supabase
              .from('coaching_sessions')
              .update({ reminder_sent_at: null })
              .eq('id', sessionId);
          }
        } else {
          await WhatsAppService.sendMessage(from, 'Sorry, I could not find that coaching session.');
        }
      }
      // Stale session reminder buttons - Finish and get partial report
      else if (buttonId.startsWith('coaching_finish_')) {
        const sessionId = buttonId.replace('coaching_finish_', '');
        logToFile('📊 User clicked Finish on stale session reminder', { sessionId, from });

        // Fetch session to get progress
        const { data: session } = await supabase
          .from('coaching_sessions')
          .select('conversation_state')
          .eq('id', sessionId)
          .single();

        if (session) {
          const questionsAnswered = session.conversation_state?.questions_answered || 0;

          // Update state to mark as user-requested early completion
          await supabase
            .from('coaching_sessions')
            .update({
              status: 'generating_report',
              conversation_state: {
                ...session.conversation_state,
                current_state: 'USER_REQUESTED_EARLY_COMPLETION',
                early_completion_at: new Date().toISOString(),
                questions_at_completion: questionsAnswered
              }
            })
            .eq('id', sessionId);

          // Queue report generation with partial flag
          const CoachingJobQueueService = require('./shared/services/coaching/coaching-job-queue.service');
          await CoachingJobQueueService.queueReport(sessionId, {
            from,
            partial: questionsAnswered < 3,
            userRequestedEarly: true
          });

          const progressMsg = questionsAnswered > 0
            ? `Got it! I'll generate your report based on the ${questionsAnswered} reflection${questionsAnswered > 1 ? 's' : ''} you provided. 📊`
            : `Got it! I'll generate your report based on your classroom audio analysis. 📊`;

          await WhatsAppService.sendMessage(from, progressMsg);
        } else {
          await WhatsAppService.sendMessage(from, 'Sorry, I could not find that coaching session.');
        }
      }
      // Vocabulary comprehension button answers
      else if (buttonId.startsWith('vocab_answer_')) {
        const selectedOption = buttonId.replace('vocab_answer_', '');  // "1", "2", or "3"
        logToFile('📖 Vocabulary answer button clicked', { buttonId, selectedOption, from });

        // Check if user is in comprehension flow
        const RedisComprehensionService = require('./shared/services/redis-comprehension.service');
        // Correct function name (was getFlowByUserId, should be findActiveFlowByUser)
        const flowData = await RedisComprehensionService.findActiveFlowByUser(user.id);

        if (flowData) {
          const assessmentId = flowData.assessment_id; // Use correct property name
          const questions = flowData.questions;
          const currentQuestionIndex = flowData.current_question_index;
          const currentQuestion = questions[currentQuestionIndex];

          // Record the answer
          const isCorrect = currentQuestion.expected_answer === selectedOption;
          const answerResult = {
            questionId: currentQuestion.id,
            questionType: currentQuestion.type,
            question: currentQuestion.question,
            studentAnswer: selectedOption,
            expectedAnswer: currentQuestion.expected_answer,
            correct: isCorrect,
            confidence: 1.0,  // Button answers are definitive
            explanation: isCorrect ? 'Correct button selection' : 'Incorrect button selection'
          };

          // recordAnswer only takes 2 params (assessmentId, answerResult)
          const updatedFlow = await RedisComprehensionService.recordAnswer(
            assessmentId,
            answerResult
          );

          logToFile('✅ Vocabulary answer recorded', {
            assessmentId,
            questionIndex: currentQuestionIndex,
            selectedOption,
            isCorrect
          });

          // Send feedback
          if (isCorrect) {
            await WhatsAppService.sendMessage(from, '✅ Correct!');
          } else {
            await WhatsAppService.sendMessage(from, `❌ That was ${currentQuestion.expected_answer}`);
          }

          // Check if more questions
          const nextQuestionIndex = updatedFlow.current_question_index;
          if (nextQuestionIndex < questions.length) {
            const nextQuestion = questions[nextQuestionIndex];

            // Send next question (handle image questions)
            if (nextQuestion.imageUrl && nextQuestion.buttons) {
              await WhatsAppService.sendImageWithButtons(
                from,
                nextQuestion.imageUrl,
                `Question ${nextQuestionIndex + 1}/${questions.length}: ${nextQuestion.question}`,
                nextQuestion.buttons
              );
            } else {
              await WhatsAppService.sendMessage(
                from,
                `Question ${nextQuestionIndex + 1}/${questions.length}: ${nextQuestion.question}`
              );
            }
          } else {
            // All questions answered - finalize
            const ComprehensionService = require('./shared/services/reading/comprehension.service');
            const { data: assessment } = await supabase
              .from('reading_assessments')
              .select('grade_level')
              .eq('id', assessmentId)
              .single();

            const comprehensionAnalysis = await ComprehensionService.analyzeComprehension(
              questions,
              updatedFlow.answers,
              assessment?.grade_level || 2,
              user.language || 'en'
            );

            // Store results
            await supabase
              .from('reading_assessments')
              .update({
                comprehension_answers: updatedFlow.answers,
                comprehension_score: comprehensionAnalysis.score,
                comprehension_analysis: comprehensionAnalysis
              })
              .eq('id', assessmentId);

            // Clear Redis state
            await RedisComprehensionService.clearFlow(assessmentId);

            // Generate combined report
            const AnalysisService = require('./shared/services/reading/analysis.service');
            await AnalysisService.generateCombinedReport(
              assessmentId,
              user.id,
              from,
              user.language || 'en'
            );
          }
        } else {
          logToFile('⚠️ No comprehension flow found for vocab answer', { userId: user.id });
          await WhatsAppService.sendMessage(from, 'Please start a reading assessment first.');
        }
      }
      // Feature video consent buttons (Integration Point 1 - after feature completion)
      else if (buttonId.startsWith('show_feature_video_') || buttonId.startsWith('skip_feature_video_')) {
        logToFile('🎥 Feature consent button clicked', { buttonId, from, userId: user?.id });

        if (user) {
          const FeatureLinkerService = require('./shared/services/feature-linker.service');
          const handled = await FeatureLinkerService.handleConsentButtonResponse(user.id, from, buttonId);

          if (!handled) {
            logToFile('⚠️ Feature consent button not handled', { buttonId, userId: user.id });
          }
        } else {
          logToFile('⚠️ No user found for feature consent button', { buttonId, from });
        }
      }
      // Keyword detection consent buttons (Integration Point 3 - chat keywords)
      else if (buttonId.startsWith('keyword_show_video_') || buttonId.startsWith('keyword_skip_video_')) {
        logToFile('🔍 Keyword consent button clicked', { buttonId, from, userId: user?.id });

        if (user) {
          const FeatureKeywordDetectorService = require('./shared/services/feature-keyword-detector.service');
          const handled = await FeatureKeywordDetectorService.handleKeywordConsentButton(user.id, from, buttonId);

          if (!handled) {
            logToFile('⚠️ Keyword consent button not handled', { buttonId, userId: user.id });
          }
        } else {
          logToFile('⚠️ No user found for keyword consent button', { buttonId, from });
        }
      }
      // Issue #35: Video Style Selection - Carousel button callback
      else if (buttonId.startsWith('style_')) {
        logToFile('🎨 Video style button clicked', { buttonId, from, userId: user?.id });

        if (user) {
          const VideoOrchestrator = require('./shared/services/video/video-orchestrator.service');
          const { parseStyleFromButtonId } = require('./shared/handlers/text-message.handler');

          // Parse style from button ID (style_photorealistic → photorealistic)
          const selectedStyle = parseStyleFromButtonId(buttonId);

          // Check if user was awaiting style selection
          const styleState = await VideoOrchestrator.checkAwaitingStyle(user.id);

          if (styleState) {
            logToFile('✅ Processing video style selection', {
              userId: user.id,
              selectedStyle,
              topic: styleState.topic
            });

            await VideoOrchestrator.handleStyleSelection(
              user,
              from,
              selectedStyle,
              styleState.sessionId,
              styleState.topic,
              styleState.language,
              styleState.customization
            );
          } else {
            // No awaiting state - might be stale button click
            logToFile('⚠️ Style button clicked but no awaiting state', { buttonId, userId: user.id });
            await WhatsAppService.sendMessage(from,
              "That style selection has expired. Please use /video to start a new video request."
            );
          }
        } else {
          logToFile('⚠️ No user found for style button', { buttonId, from });
        }
      }
      // Exam Checker buttons
      else if (ExamCheckerHandler.isExamCheckerButton(buttonId)) {
        if (user) {
          await ExamCheckerHandler.handleExamButton(buttonId, from, user);
        } else {
          logToFile('⚠️ No user found for exam checker button', { buttonId, from });
        }
      }
      // Pic-to-LP buttons
      //   pic_lp_start_/pic_explain_/pic_other_ → intent on a fresh book page
      //   pic_more_/pic_done_ → page-collection control
      else if (
        buttonId.startsWith('pic_lp_start_') ||
        buttonId.startsWith('pic_explain_')  ||
        buttonId.startsWith('pic_other_')    ||
        buttonId.startsWith('pic_more_')     ||
        buttonId.startsWith('pic_done_')
      ) {
        if (!user) {
          logToFile('⚠️ Pic-LP button from unregistered sender', { buttonId, from });
        } else {
          const { getUserLanguage } = require('./shared/utils/language-cache');
          const { logEvent } = require('./shared/utils/structured-logger');
          const PageCollector = require('./shared/services/pic-to-lp/page-collector.service');
          const PicLpSession = require('./shared/services/pic-to-lp/pic-lp-session.service');
          const lang = (await getUserLanguage(user.id)) || user.preferred_language || 'en';
          // Session ID is the suffix after the last '_'
          const sessionId = buttonId.slice(buttonId.lastIndexOf('_') + 1);

          logToFile('📚 Pic-LP button tapped', { buttonId, sessionId, from, userId: user.id });

          if (buttonId.startsWith('pic_lp_start_')) {
            logEvent('pic_lp.intent_chosen', { sessionId, intent: 'lp' });
            await PageCollector.startCollectingFromIntent({ sessionId, from, language: lang });
          } else if (buttonId.startsWith('pic_explain_')) {
            logEvent('pic_lp.intent_chosen', { sessionId, intent: 'explain' });
            await PicLpSession.updateStatus(sessionId, 'cancelled');
            const isUrdu = lang === 'ur';
            await WhatsAppService.sendMessage(
              from,
              isUrdu
                ? '👍 ٹھیک ہے۔ موضوع کی وضاحت کے لیے مجھے ایک اور تصویر بھیج دیں — میں اسے سمجھا دوں گی۔'
                : "👍 Got it. Send me the page again and I'll explain the topic in detail."
            );
          } else if (buttonId.startsWith('pic_other_')) {
            logEvent('pic_lp.intent_chosen', { sessionId, intent: 'other' });
            await PicLpSession.updateStatus(sessionId, 'cancelled');
            const isUrdu = lang === 'ur';
            await WhatsAppService.sendMessage(
              from,
              isUrdu
                ? '👍 ٹھیک ہے۔ مجھے بتائیں کہ آپ کو کیا چاہیے۔'
                : "👍 No problem. Just tell me what you'd like help with."
            );
          } else if (buttonId.startsWith('pic_more_')) {
            const isUrdu = lang === 'ur';
            await WhatsAppService.sendMessage(
              from,
              isUrdu
                ? '📚 ٹھیک ہے، اگلا صفحہ بھیج دیں۔ (زیادہ سے زیادہ 5 صفحات)'
                : '📚 Great, please send the next page. (Maximum 5 pages)'
            );
          } else if (buttonId.startsWith('pic_done_')) {
            await PageCollector.onComplete({ sessionId, from, language: lang, trigger: 'done_clicked' });
          }
        }
      }
      // Quiz invite buttons (free-message path) — a parent taps "Start Quiz"
      // or "Not now". No Rumi account required (parent isn't necessarily a user).
      else if (buttonId === 'quiz_invite_start') {
        const QuizSessionService = require('./shared/services/quiz/quiz-session.service');
        logToFile('▶️ quiz_invite_start tapped', { from });
        await QuizSessionService.startQuizFromInvite(from);
      }
      else if (buttonId === 'quiz_invite_skip') {
        const QuizSessionService = require('./shared/services/quiz/quiz-session.service');
        logToFile('⏭️ quiz_invite_skip tapped', { from });
        const state = await QuizSessionService.getActiveState(from);
        if (state) await QuizSessionService.endSession(from, state, 'incomplete');
      }
      // Quiz answer buttons: quiz_<questionId>_<A|B|C>
      else if (/^quiz_[a-zA-Z0-9\-]+_[ABC]$/i.test(buttonId)) {
        const QuizSessionService = require('./shared/services/quiz/quiz-session.service');
        logToFile('🅰️ Quiz answer button tapped', { buttonId, from });
        const state = await QuizSessionService.getActiveState(from);
        if (state) {
          await QuizSessionService.handleAnswer(from, buttonId, state);
        } else {
          logToFile('⚠️ Quiz answer tapped but no active state', { buttonId, from });
        }
      }
      // Follow-up LP buttons (post-report): stash intent + ask for next topic;
      // text-message.handler intercepts the reply and queues the LP.
      else if (
        buttonId.startsWith('quiz_revise_next_') ||
        buttonId.startsWith('quiz_revise_only_') ||
        buttonId.startsWith('quiz_extend_') ||
        buttonId.startsWith('quiz_bridge_')
      ) {
        const QuizFollowUpService = require('./shared/services/quiz/quiz-follow-up.service');
        await QuizFollowUpService.handleFollowUpButton(buttonId, user, from);
      }
      else if (buttonId === 'quiz_skip_followup') {
        logToFile('⏭️ quiz_skip_followup tapped', { from, userId: user?.id });
        // Silent skip — teacher acknowledged the report, no follow-up LP this round.
      }
      // Two-button confirmation on a quiz intent (send to class vs show in chat).
      else if (buttonId === 'quiz_send_to_class' || buttonId === 'quiz_show_in_chat') {
        try {
          const QuizIntentRouter = require('./shared/services/quiz/quiz-intent-router.service');
          await QuizIntentRouter.handleConfirmationButton(buttonId, user, from);
        } catch (err) {
          logToFile('❌ quiz intent button routing failed', { buttonId, error: err.message });
        }
      }
      // Student Video Library post-delivery survey (👍 Yes / 👎 Not really).
      else if (buttonId.startsWith('student_video_feedback_yes_') || buttonId.startsWith('student_video_feedback_no_')) {
        const StudentVideoFeedbackService = require('./shared/services/student-video-feedback.service');
        await StudentVideoFeedbackService.handleFeedbackButton(buttonId, from);
      }
      // Video quizzes — the offer after a video, an answer tap, and the
      // share-with-class offer. All three use the `vq_` prefix so they can
      // never collide with the parent-quiz `quiz_` ids handled elsewhere.
      else if (buttonId.startsWith('vq_')) {
        const VideoQuizService = require('./shared/services/quiz/video-quiz.service');
        const VideoQuizShare = require('./shared/services/quiz/video-quiz-share.service');
        // Invite-a-friend offer. handleAnswer stays LAST: it treats anything
        // left as an answer id, so a new offer button placed after it would be
        // swallowed as a wrong answer.
        const VideoQuizInvite = require('./shared/services/quiz/video-quiz-invite.service');
        // The watch-more offer (vq_more_*), chained after a declined invite.
        // Same before-handleAnswer placement, same reason.
        const VideoQuizBinge = require('./shared/services/quiz/video-quiz-binge.service');
        const handled = await VideoQuizService.handleOfferButton(buttonId, from)
          || await VideoQuizShare.handleShareButton(buttonId, from)
          || await VideoQuizInvite.handleInviteButton(buttonId, from)
          || await VideoQuizBinge.handleMoreButton(buttonId, from)
          || await VideoQuizService.handleAnswer(from, buttonId);
        if (!handled) {
          logToFile('⚠️ unrouted vq_ button', { buttonId, from });
        }
      }
      // Lesson quiz: which language the quiz should be written in
      // (tq_lang_<code>_<quizId>, any configured quiz language). Matched
      // BEFORE the generic `tq_` branch, which would otherwise take it.
      // With the lesson quiz switched off (TRANSCRIPT_QUIZ_ENABLED, or
      // RUMI_FEATURE_LESSON_QUIZ=off in the console) an old tq_ button does
      // nothing, like every other door into it.
      else if (buttonId.startsWith('tq_lang_')) {
        const TranscriptQuizOffer = require('./shared/services/quiz/transcript-quiz-offer.service');
        if (!TranscriptQuizOffer.enabled()) {
          logToFile('⚠️ lesson quiz is off: tq_ tap ignored', { buttonId });
        } else if (!(await TranscriptQuizOffer.handleLanguageButton(buttonId, from, user))) {
          logToFile('⚠️ unrouted tq_lang_ button', { buttonId, from });
        }
      }
      // Lesson quiz: the post-coaching offer (tq_yes_/tq_no_) and the /quiz
      // actions (tq_link_/tq_report_…). Its own prefix on purpose — never
      // `quiz_` (parent quiz) or `vq_` (video quiz).
      else if (buttonId.startsWith('tq_')) {
        const TranscriptQuizOffer = require('./shared/services/quiz/transcript-quiz-offer.service');
        const TranscriptQuizList = require('./shared/services/quiz/transcript-quiz-list.service');
        if (!TranscriptQuizOffer.enabled()) {
          logToFile('⚠️ lesson quiz is off: tq_ tap ignored', { buttonId });
        } else {
          const handled = await TranscriptQuizOffer.handleOfferButton(buttonId, from)
            || await TranscriptQuizList.handleActionButton(buttonId, from);
          if (!handled) {
            logToFile('⚠️ unrouted tq_ button', { buttonId, from });
          }
        }
      }
      // Edit-class multi-class picker: open the edit-class flow for the chosen class.
      else if (buttonId.startsWith('edit_class_')) {
        const listId = buttonId.replace('edit_class_', '');
        logToFile('📋 Edit class button selected', { listId, userId: user?.id, from });
        if (!user?.id) {
          await WhatsAppService.sendMessage(from, 'Sorry, I could not identify your account. Please try "edit class" again.');
        } else if (!nativeFlowIdFor(from, constants.EDIT_CLASS_FLOW_ID)) {
          await WhatsAppService.sendMessage(from, 'Sorry, class editing is not available right now. Please try again later.');
        } else {
          const { data: classRow } = await supabase
            .from('student_lists')
            .select('id, class_name, section')
            .eq('id', listId)
            .eq('user_id', user.id)
            .eq('is_active', true)
            .single();
          if (!classRow) {
            await WhatsAppService.sendMessage(from, 'I could not find that class. Please say "edit class" to refresh your class list.');
          } else {
            const flowToken = `${user.id}:${classRow.id}`;
            await WhatsAppService.sendFlow(from, {
              flowId: constants.EDIT_CLASS_FLOW_ID,
              header: '📋 Edit Class',
              body: `Edit roster for ${classRow.section ? `${classRow.class_name} - ${classRow.section}` : classRow.class_name}`,
              buttonText: 'Edit Class',
              flowToken
            });
          }
        }
      } else {
        logToFile('⚠️ Unknown button ID', { buttonId });
      }
    } else if (messageType === 'button' && message.button) {
      // Issue #35: Handle carousel template button responses
      // Carousel template buttons come as messageType='button' with payload in message.button.payload
      const buttonPayload = message.button.payload;
      const buttonText = message.button.text;

      logToFile('🎠 Carousel template button clicked', {
        buttonPayload,
        buttonText,
        from,
        userId: user?.id
      });

      // Observe: a teacher tapped the report-invite template (observe_report_<id>).
      // The tap may come from someone with no account yet, so it needs no user.
      if (buttonPayload && buttonPayload.startsWith('observe_report_')) {
        const { handleReportTap } = require('./shared/services/observe/observe-send.service');
        if (await handleReportTap(from, buttonPayload)) return;
      }

      // Handle style_* payloads from video style carousel
      if (buttonPayload && buttonPayload.startsWith('style_')) {
        if (user) {
          const VideoOrchestrator = require('./shared/services/video/video-orchestrator.service');
          const { parseStyleFromButtonId } = require('./shared/handlers/text-message.handler');

          // Parse style from payload (style_photorealistic → photorealistic)
          const selectedStyle = parseStyleFromButtonId(buttonPayload);

          // Check if user was awaiting style selection
          const styleState = await VideoOrchestrator.checkAwaitingStyle(user.id);

          if (styleState) {
            logToFile('✅ Processing video style selection (carousel template)', {
              userId: user.id,
              selectedStyle,
              topic: styleState.topic
            });

            await VideoOrchestrator.handleStyleSelection(
              user,
              from,
              selectedStyle,
              styleState.sessionId,
              styleState.topic,
              styleState.language,
              styleState.customization
            );
          } else {
            // No awaiting state - might be stale button click
            logToFile('⚠️ Style carousel button clicked but no awaiting state', {
              buttonPayload,
              userId: user.id
            });
            await WhatsAppService.sendMessage(from,
              "That style selection has expired. Please use /video to start a new video request."
            );
          }
        } else {
          logToFile('⚠️ No user found for carousel button', { buttonPayload, from });
        }
      } else if (buttonPayload && buttonPayload.startsWith('menu_')) {
        // Handle menu_* payloads from feature menu carousel
        if (user) {
          const MenuService = require('./shared/services/menu.service');

          logToFile('📋 Processing menu selection (carousel/list)', {
            userId: user.id,
            buttonPayload
          });

          await MenuService.handleMenuButtonResponse(
            user,
            from,
            buttonPayload,
            user.language || 'en'
          );
        } else {
          logToFile('⚠️ No user found for menu button', { buttonPayload, from });
        }
      } else {
        logToFile('⚠️ Unknown carousel button payload', { buttonPayload, buttonText });
      }
    } else if (messageType === 'interactive' && message.interactive?.type === 'nfm_reply') {
      // Handle WhatsApp Flow submissions (registration, reading assessment, etc.)
      const flowName = message.interactive?.nfm_reply?.name || '';

      // Parse response_json to determine flow type
      let responseJson = {};
      try {
        responseJson = JSON.parse(message.interactive?.nfm_reply?.response_json || '{}');
      } catch (error) {
        logToFile('❌ Failed to parse flow response_json', { from, error: error.message });
      }

      // Video-quiz Flow submissions are routed on the FLOW TOKEN, not on the
      // response shape — detectFlowType keys on field names, and a generic
      // {screen_0_..: "2"} payload would be guessed at. The token is ours by
      // construction, so there is nothing to infer.
      const vqToken = responseJson.flow_token || message.interactive?.nfm_reply?.flow_token || '';

      // A new student's name + class, submitted in one Flow screen. Routed on
      // our own token, because {student_name, student_class} is a shape any
      // form could send.
      if (typeof vqToken === 'string' && vqToken.startsWith('vqjoin:')) {
        try {
          const VideoQuizShare = require('./shared/services/quiz/video-quiz-share.service');
          const handled = await VideoQuizShare.handleJoinFlowReply(from, vqToken, responseJson);
          if (handled) return;
        } catch (joinErr) {
          logToFile('❌ student join Flow reply routing failed', { error: joinErr.message });
        }
      }

      // The lesson-plan form (menu > Lesson plan): subject, grade and topic.
      // Routed on its own "lpform_<userId>" token, before the detector.
      if (typeof vqToken === 'string' && vqToken.startsWith('lpform_')) {
        try {
          const FlowResponseHandler = require('./shared/handlers/flow-response.handler');
          if (await FlowResponseHandler.handleLessonPlanFormFlow(message, from, user?.id)) return;
        } catch (lpFormErr) {
          logToFile('❌ lesson plan form reply failed', { from, error: lpFormErr.message });
          await WhatsAppService.sendMessage(from, 'Sorry, I could not start that lesson plan. Please tell me the subject, topic and grade.');
          return;
        }
      }

      // A picture-question answer comes back as a Flow submission.
      if (typeof vqToken === 'string' && vqToken.startsWith('vq:')) {
        try {
          const [, , questionId] = vqToken.split(':');
          // The Flow returns the option id we put in `options[].id` — its index.
          const picked = Object.entries(responseJson)
            .filter(([k]) => k !== 'flow_token')
            .map(([, v]) => v)
            .find((v) => /^\d+$/.test(String(v)));
          if (questionId && picked !== undefined) {
            const VideoQuizService = require('./shared/services/quiz/video-quiz.service');
            await VideoQuizService.handleAnswer(from, `vq_${questionId}_${picked}`);
            return;
          }
          logToFile('⚠️ video-quiz Flow reply had no option index', { vqToken, responseJson });
        } catch (vqFlowErr) {
          logToFile('❌ video-quiz Flow reply routing failed', { error: vqFlowErr.message });
        }
      }

      // The coach's observation form (/observe). Routed on its own
      // observe_action tag before the detector: its "<observerId>:<sessionId>"
      // token would otherwise read as an attendance Flow.
      if (responseJson.observe_action !== undefined) {
        try {
          const ObserveDraft = require('./shared/services/observe/observe-draft.service');
          await ObserveDraft.completeFromFlow(user, from, responseJson);
        } catch (observeFlowErr) {
          // The edits are already saved by the endpoint; only the ack failed.
          logToFile('❌ observe form Flow reply failed', { from, error: observeFlowErr.message });
        }
        return;
      }

      // Use centralized flow type detection (fixes registration→attendance misrouting)
      const { detectFlowType } = require('./shared/utils/flow-type-detector');
      const flowType = detectFlowType(responseJson);

      logToFile('📋 Processing flow submission', {
        from,
        flowName,
        flowType,
        responseFields: Object.keys(responseJson)
      });

      const FlowResponseHandler = require('./shared/handlers/flow-response.handler');

      if (flowType === 'reading_assessment') {
        // Reading Assessment Flow
        logToFile('📖 Detected reading assessment flow submission', {
          from,
          responseFields: Object.keys(responseJson)
        });

        try {
          const success = await FlowResponseHandler.handleReadingAssessmentFlow(message, from, user.id);

          if (!success) {
            logToFile('❌ Reading assessment flow processing failed', { from, responseJson });
          } else {
            logToFile('✅ Reading assessment flow processed successfully', { from });
          }
        } catch (flowError) {
          logToFile('❌ Exception in reading assessment flow handler', {
            from,
            error: flowError.message,
            stack: flowError.stack,
            responseJson
          });
        }
      } else if (flowType === 'registration') {
        // Registration Flow
        logToFile('📝 Detected registration flow submission', {
          from,
          responseFields: Object.keys(responseJson)
        });

        try {
          const success = await FlowResponseHandler.handleRegistrationFlow(message, from, user?.id);

          if (!success) {
            logToFile('❌ Registration flow processing failed', { from, responseJson });
            await WhatsAppService.sendMessage(from, 'Sorry, something went wrong with your registration. Please try /register to try again.');
          } else {
            logToFile('✅ Registration flow processed successfully', { from });
          }
        } catch (flowError) {
          logToFile('❌ Exception in registration flow handler', {
            from,
            error: flowError.message,
            stack: flowError.stack
          });
          await WhatsAppService.sendMessage(from, 'Sorry, something went wrong with your registration. Please try /register to try again.');
        }
      } else if (flowType === 'attendance_setup') {
        // Attendance Setup Flow - creating a new class
        logToFile('📋 Detected attendance setup flow submission', {
          from,
          responseFields: Object.keys(responseJson)
        });

        try {
          const success = await FlowResponseHandler.handleAttendanceSetupFlow(message, from, user?.id);

          if (!success) {
            logToFile('❌ Attendance setup flow processing failed', { from, responseJson });
            await WhatsAppService.sendMessage(from, 'Sorry, there was an error setting up your class. Please try again.');
          } else {
            logToFile('✅ Attendance setup flow processed successfully', { from });
          }
        } catch (flowError) {
          logToFile('❌ Exception in attendance setup flow handler', {
            from,
            error: flowError.message,
            stack: flowError.stack
          });
          await WhatsAppService.sendMessage(from, 'Sorry, there was an error setting up your class. Please try again.');
        }
      } else if (flowType === 'attendance_marking') {
        // Attendance Marking Flow - marking students absent
        logToFile('📋 Detected attendance marking flow submission', {
          from,
          responseFields: Object.keys(responseJson)
        });

        try {
          const success = await FlowResponseHandler.handleAttendanceMarkingFlow(message, from, user?.id);

          if (!success) {
            logToFile('❌ Attendance marking flow processing failed', { from, responseJson });
            await WhatsAppService.sendMessage(from, 'Sorry, there was an error recording attendance. Please try again.');
          } else {
            logToFile('✅ Attendance marking flow processed successfully', { from });
          }
        } catch (flowError) {
          logToFile('❌ Exception in attendance marking flow handler', {
            from,
            error: flowError.message,
            stack: flowError.stack
          });
          await WhatsAppService.sendMessage(from, 'Sorry, there was an error recording attendance. Please try again.');
        }
      } else {
        // Unknown flow type
        logToFile('⚠️ Received unknown flow submission', {
          from,
          flowType,
          responseFields: Object.keys(responseJson)
        });

        await WhatsAppService.sendMessage(
          from,
          "Thanks for your response! Type /menu to see what I can help you with."
        );
      }
    } else if (messageType === 'interactive' && message.interactive?.type === 'list_reply') {
      // Handle interactive list responses (Reading Assessment)
      const listReply = message.interactive.list_reply;
      const listId = listReply.id;
      logToFile('📋 Interactive list item selected', { listId, from });

      if (listId.startsWith('observe_')) {
        const { handleObserveInteractive } = require('./shared/handlers/observe-interactive.handler');
        if (await handleObserveInteractive(user, from, listId)) return;
      }

      // Test papers (tp_ ids): source, chapter, size, language, my papers.
      if (await routeTestPaperSelection({ user, from, id: listId })) {
        res.status(200).send('EVENT_RECEIVED');
        return;
      }

      // Video-quiz answers arrive as list_reply whenever the question has 4
      // options or a title too long for a 20-char button. Same `vq_` ids as
      // the button path — routed here too, or a four-option question would
      // accept no answer at all.
      if (listId.startsWith('vq_')) {
        const VideoQuizService = require('./shared/services/quiz/video-quiz.service');
        if (await VideoQuizService.handleAnswer(from, listId)) { ack(); return; }
      }

      // Lesson quiz: the language ask sent as a list (more than three quiz
      // languages) — the same ids as its buttons.
      if (listId.startsWith('tq_lang_')) {
        const TranscriptQuizOffer = require('./shared/services/quiz/transcript-quiz-offer.service');
        if (!TranscriptQuizOffer.enabled()) {
          logToFile('⚠️ lesson quiz is off: tq_ row ignored', { listId });
        } else if (!(await TranscriptQuizOffer.handleLanguageButton(listId, from, user))) {
          logToFile('⚠️ unrouted tq_lang_ list row', { listId });
        }
        ack();
        return;
      }

      // Lesson quiz: a row tapped in the /quiz list (a lesson, a plan, an
      // existing quiz, the topic / classic / video rows) or its "older" page.
      if (listId.startsWith('tq_pick_') || listId.startsWith('tq_page_')) {
        const TranscriptQuizOffer = require('./shared/services/quiz/transcript-quiz-offer.service');
        const TranscriptQuizList = require('./shared/services/quiz/transcript-quiz-list.service');
        if (!TranscriptQuizOffer.enabled()) {
          logToFile('⚠️ lesson quiz is off: tq_ row ignored', { listId });
        } else if (listId === TranscriptQuizList.MENU_CLASSIC && user?.id) {
          // The classic quiz keeps its Redis state per chat session, as /quiz
          // started it before the lesson quiz: without the session the state
          // key was `quiz:awaiting_lp_selection:null`.
          const { getOrCreateSession } = require('./shared/database/bot-helpers');
          const sessionId = await getOrCreateSession(user.id);
          await TranscriptQuizList.handleListPick(listId, from, user, { sessionId });
        } else {
          await TranscriptQuizList.handleListPick(listId, from, user);
        }
        ack();
        return;
      }

      // The lesson-plan picker of the coaching flow (lp_select_/lp_upload_/lp_none_).
      if (/^lp_(select|upload|none)_/.test(listId)) {
        const { handleLpListSelection } = require('./shared/services/coaching/lp-coaching/lp-list-selection.handler');
        if (await handleLpListSelection(listId, from)) return;
      }

      // /quiz's class picker. QuizOrchestrator.initiateQuizRequest builds these
      // `quiz_class_<studentListId>` rows and continueWithClass() is documented
      // as "Called from whatsapp-bot.js list_reply handler" — but nothing ever
      // called it, so picking a class did nothing on ANY channel ("⚠️ Unknown
      // list item ID") and /quiz could not be completed at all. continueWithClass
      // re-reads its own Redis state (topic, session, language), so the class id
      // is all it needs from here.
      if (listId.startsWith('quiz_class_') && user?.id) {
        const classId = listId.slice('quiz_class_'.length);
        try {
          const QuizOrchestrator = require('./shared/services/quiz/quiz-orchestrator.service');
          await QuizOrchestrator.continueWithClass(user, from, classId, user.language || 'en');
        } catch (quizErr) {
          logToFile('❌ quiz class selection failed', { classId, error: quizErr.message });
          await WhatsAppService.sendMessage(from, 'Sorry, something went wrong. Please try /quiz again.');
        }
        ack();
        return;
      }

      // CRITICAL: Get the CURRENT session first, then query conversations in THAT session
      const { getOrCreateSession } = require('./shared/database/bot-helpers');
      const currentSessionId = await getOrCreateSession(user.id);

      logToFile('📋 Current session retrieved', { currentSessionId });

      // Get conversation state for the CURRENT session (not just any recent conversation)
      // Note: Multiple conversations can exist in same session, so we get the most recent one
      const { data: conversationsList, error: sessionError } = await supabase
        .from('conversations')
        .select('session_id, current_state')
        .eq('user_id', user?.id)
        .eq('session_id', currentSessionId)  // CRITICAL: Filter by current session
        .not('current_state', 'is', null)  // Only get conversations with state set
        .order('created_at', { ascending: false })
        .limit(1);

      // Get first result (most recent conversation with state)
      const sessionData = conversationsList?.[0] || null;
      const sessionId = sessionData?.session_id || currentSessionId;  // Fallback to current session
      const currentState = sessionData?.current_state;

      logToFile('📋 Interactive list - session state check', {
        listId,
        currentSessionId,
        sessionDataFound: !!sessionData,
        sessionId,
        currentState,
        sessionError: sessionError?.message
      });

      // Reading Assessment language selection
      if (listId.startsWith('reading_lang_')) {
        const language = listId.replace('reading_lang_', ''); // 'en' or 'ur'

        if (currentState !== 'AWAITING_READING_LANGUAGE') {
          logToFile('⚠️ Invalid state for language selection', {
            currentState: currentState || 'null/undefined',
            expectedState: 'AWAITING_READING_LANGUAGE',
            sessionDataFound: !!sessionData,
            userId: user?.id
          });
          await WhatsAppService.sendMessage(
            from,
            'Sorry, this selection is no longer valid. Please start a new reading test with /reading test'
          );
          return;
        }

        try {
          await ReadingAssessmentService.handleLanguageSelection(
            user.id,
            sessionId,
            from,
            language,
            user.preferred_language || 'en'
          );
          logToFile('✅ Language selection processed', { userId: user.id, language });
        } catch (error) {
          logToFile('❌ Error processing language selection', {
            userId: user.id,
            error: error.message,
            stack: error.stack
          });
          await WhatsAppService.sendMessage(
            from,
            'Sorry, there was an error processing your selection. Please try again with /reading test'
          );
        }
      }
      // Reading Assessment grade level selection
      else if (listId.startsWith('reading_grade_')) {
        const gradeLevel = parseInt(listId.replace('reading_grade_', '')); // 0-4

        if (currentState !== 'AWAITING_READING_GRADE') {
          logToFile('⚠️ Invalid state for grade selection', { currentState, expectedState: 'AWAITING_READING_GRADE' });
          await WhatsAppService.sendMessage(
            from,
            'Sorry, this selection is no longer valid. Please start a new reading test with /reading test'
          );
          return;
        }

        try {
          await ReadingAssessmentService.handleGradeSelection(
            user.id,
            sessionId,
            from,
            gradeLevel,
            user.preferred_language || 'en'
          );
          logToFile('✅ Grade selection processed', { userId: user.id, gradeLevel });
        } catch (error) {
          logToFile('❌ Error processing grade selection', {
            userId: user.id,
            error: error.message,
            stack: error.stack
          });
          await WhatsAppService.sendMessage(
            from,
            'Sorry, there was an error processing your selection. Please try again with /reading test'
          );
        }
      }
      // Language preference selection (from /language command)
      else if (listId.startsWith('lang_')) {
        const languageCode = listId.replace('lang_', ''); // 'auto', 'en', 'ur', 'pa-PK', etc.

        logToFile('🌐 Language preference selection', { listId, languageCode, userId: user?.id });

        try {
          if (languageCode === 'auto' && !isAutoDetectEnabled()) {
            // A tap on an old list's Auto-detect row after the deployment
            // switched detection off: ask for a real choice instead.
            await WhatsAppService.sendLanguageSelectionList(from, user?.preferred_language || 'en', getUserLanguageRegion(user));
          } else if (languageCode === 'auto') {
            // Auto-detect mode: unlock language (uses consolidated language-cache function)
            const success = await setLanguageLock(user.id, false);

            if (!success) {
              logToFile('❌ Failed to update language preference', { userId: user.id });
              await WhatsAppService.sendMessage(from, 'Sorry, there was an error updating your language preference. Please try again.');
              return;
            }

            // Send confirmation in user's current language
            const confirmMessage = user.preferred_language === 'ur'
              ? '✅ آٹو ڈیٹیکٹ فعال ہو گیا۔ اب میں خودکار طور پر آپ کی زبان پہچانوں گا۔'
              : '✅ Auto-detect enabled. I will now automatically detect your language.';

            await WhatsAppService.sendMessage(from, confirmMessage);
            logToFile('✅ Language set to auto-detect', { userId: user.id });

            // Auto-detect also answers /register's language question.
            await RegisterLanguageGate.continueIfPending(user, from, user.preferred_language || 'en');
          } else {
            // Specific language selected: set language and lock it (uses consolidated language-cache function)
            const success = await setUserLanguage(user.id, languageCode, true);

            if (!success) {
              logToFile('❌ Failed to update language preference', { userId: user.id, languageCode });
              await WhatsAppService.sendMessage(from, 'Sorry, there was an error updating your language preference. Please try again.');
              return;
            }

            // Send confirmation in the newly selected language
            // IMPORTANT: Pakistani languages use Perso-Arabic/Shahmukhi scripts, NOT Gurmukhi/Devanagari
            const confirmMessages = {
              'en': '✅ Language set to English. I will now respond in English.',
              'ur': '✅ زبان اردو میں تبدیل ہو گئی۔ اب میں اردو میں جواب دوں گا۔',
              'ar': '✅ تم تغيير اللغة إلى العربية. سأرد الآن بالعربية.',
              'es': '✅ Idioma cambiado a español. Ahora responderé en español.',
              'pa-PK': '✅ زبان پنجابی تے سیٹ ہو گئی۔ ہن میں پنجابی وچ جواب دیاں گا۔',  // Shahmukhi script
              'sd-PK': '✅ ٻولي سنڌي تي سيٽ ٿي وئي۔ هاڻي مان سنڌي ۾ جواب ڏيندس۔',  // Arabic-Sindhi script
              'ps-PK': '✅ ژبه پښتو ته ټاکل شوه۔ اوس به زه په پښتو ځواب ورکوم۔',  // Pashto script
              'bal-PK': '✅ زبان بلوچی ءَ سیٹ بوت۔ انچو من بلوچی ءَ جواب دیان۔',  // Balochi script
              'ta-LK': '✅ மொழி தமிழ் என்று அமைக்கப்பட்டது. இனி நான் தமிழில் பதிலளிப்பேன்.',  // Sri Lankan Tamil
              // India market (Brahmic scripts, LTR)
              'hi': '✅ भाषा हिंदी पर सेट हो गई। अब मैं हिंदी में जवाब दूँगा।',
              'bn': '✅ ভাষা বাংলায় সেট হয়েছে। এখন আমি বাংলায় উত্তর দেব।',
              'mr': '✅ भाषा मराठीवर सेट झाली. आता मी मराठीत उत्तर देईन.',
              'te': '✅ భాష తెలుగుకు సెట్ అయ్యింది. ఇప్పుడు నేను తెలుగులో సమాధానం ఇస్తాను.',
              'ta-IN': '✅ மொழி தமிழ் என அமைக்கப்பட்டது. இனி நான் தமிழில் பதிலளிப்பேன்.',
              'kn': '✅ ಭಾಷೆ ಕನ್ನಡಕ್ಕೆ ಸೆಟ್ ಆಗಿದೆ. ಇನ್ನು ನಾನು ಕನ್ನಡದಲ್ಲಿ ಉತ್ತರಿಸುತ್ತೇನೆ.'
            };

            const confirmMessage = confirmMessages[languageCode] || `✅ Language set to ${languageCode}.`;
            await WhatsAppService.sendMessage(from, confirmMessage);
            logToFile('✅ Language preference updated', { userId: user.id, languageCode, locked: true });
            OutboundLanguage.forget(from); // the language guard uses the new language from the next send

            // If this choice answers /register's language question, open the form now.
            await RegisterLanguageGate.continueIfPending(user, from, languageCode);
          }
        } catch (error) {
          logToFile('❌ Error processing language selection', {
            userId: user?.id,
            languageCode,
            error: error.message,
            stack: error.stack
          });
          await WhatsAppService.sendMessage(from, 'Sorry, there was an error processing your selection. Please try again with /language');
        }
      }
      // Issue #35: Video style selection via list fallback (when carousel template fails)
      else if (listId.startsWith('style_')) {
        logToFile('🎨 Video style list selection detected (fallback)', { listId, userId: user?.id });

        if (user) {
          const VideoOrchestrator = require('./shared/services/video/video-orchestrator.service');
          const { parseStyleFromButtonId } = require('./shared/handlers/text-message.handler');

          // Parse style from list ID (style_photorealistic → photorealistic)
          const selectedStyle = parseStyleFromButtonId(listId);

          // Check if user was awaiting style selection
          const styleState = await VideoOrchestrator.checkAwaitingStyle(user.id);

          if (styleState) {
            logToFile('✅ Processing video style selection (list fallback)', {
              userId: user.id,
              selectedStyle,
              topic: styleState.topic
            });

            await VideoOrchestrator.handleStyleSelection(
              user,
              from,
              selectedStyle,
              styleState.sessionId,
              styleState.topic,
              styleState.language,
              styleState.customization
            );
          } else {
            // No awaiting state - might be stale selection
            logToFile('⚠️ Style list selection but no awaiting state', { listId, userId: user.id });
            await WhatsAppService.sendMessage(from,
              "That style selection has expired. Please use /video to start a new video request."
            );
          }
        } else {
          logToFile('⚠️ No user found for style list selection', { listId, from });
        }
      }
      // Feature menu selection via list fallback (when carousel template fails)
      else if (listId.startsWith('menu_')) {
        logToFile('📋 Menu list selection detected (fallback)', { listId, userId: user?.id });

        if (user) {
          const MenuService = require('./shared/services/menu.service');

          logToFile('✅ Processing menu selection (list fallback)', {
            userId: user.id,
            listId
          });

          await MenuService.handleMenuButtonResponse(
            user,
            from,
            listId,
            user.language || 'en'
          );
        } else {
          logToFile('⚠️ No user found for menu list selection', { listId, from });
        }
      }
      // Video language selection (Issue #8 fix - handler was missing)
      else if (['en', 'ur', 'ar', 'es', 'bal-PK', 'sd-PK', 'ps-PK', 'pa-PK', 'ta-LK'].includes(listId)) {
        logToFile('🎬 Video language selection detected', { listId, userId: user?.id });

        try {
          const VideoOrchestrator = require('./shared/services/video/video-orchestrator.service');
          const languageState = await VideoOrchestrator.checkAwaitingLanguage(user.id);

          if (languageState) {
            await VideoOrchestrator.handleLanguageSelection(
              user,
              from,
              listId,
              languageState.sessionId,
              languageState.topic
            );
            logToFile('✅ Video language selection processed', { userId: user.id, language: listId });
          } else {
            // No video language state - might be stale selection
            logToFile('⚠️ Video language selection but no awaiting state', { listId, userId: user?.id });
          }
        } catch (error) {
          logToFile('❌ Error processing video language selection', {
            userId: user?.id,
            language: listId,
            error: error.message,
            stack: error.stack
          });
          await WhatsAppService.sendMessage(from, 'Sorry, there was an error processing your language selection. Please try /video again.');
        }
      }
      else {
        logToFile('⚠️ Unknown list item ID', { listId });
      }
    } else {
      // Handle unsupported message types
      logToFile(`⚠️ Unsupported message type: ${messageType}`);
      await WhatsAppService.sendMessage(
        from,
        'میں صرف متن اور آواز پیغامات کا جواب دے سکتا ہوں۔' // I can only respond to text and voice messages
      );
    }

    // Always respond with 200 OK to acknowledge receipt
    res.status(200).send('EVENT_RECEIVED');
  } catch (error) {
    logToFile('❌ Error processing webhook', {
      error: error.message,
      stack: error.stack
    });
    res.status(200).send('EVENT_RECEIVED'); // Still send 200 to avoid retries
  }
  }, { send: sendText, lang: () => senderLang })); // End of runWithCorrelation
}

// Note: POST /webhook is now handled by WhatsApp Gateway router mounted above

/**
 * Handle document messages (classroom audio or lesson plan uploads for coaching)
 * @param {Object} message - WhatsApp message object
 * @param {string} from - Sender phone number
 * @param {Object|null} user - User object from database
 * @returns {Promise<void>}
 */
async function handleDocumentMessage(message, from, user) {
  logToFile('📄 Document received', { from, documentId: message.document.id });

  // Check if user exists
  if (!user) {
    await WhatsAppService.sendMessage(from, "Please complete registration first.");
    return;
  }

  try {
    // A chapter the teacher was asked to send for a test paper.
    if (await routeTestPaperDocument({ user, from, message })) return;

    const documentId = message.document.id;
    const mimeType = message.document.mime_type || '';

    logToFile('Document details', { documentId, mimeType, filename: message.document.filename });

    // CLASSROOM COACHING DETECTION: Check if document is an audio file (15+ minutes)
    const isAudioDocument = mimeType.includes('audio') ||
                           mimeType.includes('m4a') ||
                           mimeType.includes('mp3') ||
                           mimeType.includes('mpeg') ||
                           mimeType.includes('wav');

    if (isAudioDocument) {
      logToFile('🎵 Audio document detected, checking duration...');

      try {
        // Download audio to check duration with ffprobe
        // WhatsApp API doesn't provide duration for documents, only for voice messages
        logToFile('Downloading audio document to check duration...');
        const audioBuffer = await WhatsAppService.downloadMedia(documentId);
        logToFile('Audio downloaded', { bufferSize: audioBuffer.length });

        // Get duration using ffprobe
        const AudioService = require('./shared/services/audio.service');
        const audioDuration = await AudioService.getAudioDuration(audioBuffer);
        const audioDurationRounded = Math.round(audioDuration); // Round to integer for database

        logToFile('Audio duration extracted via ffprobe', {
          duration: audioDuration,
          durationRounded: audioDurationRounded,
          durationMinutes: Math.round(audioDuration / 60),
          mimeType
        });

        // OBSERVE: a coach's lesson recording usually arrives as a FILE. It is
        // an observation (or a debrief), never the coach's own coaching — the
        // observe router decides before the self-coaching threshold below.
        const ObserveGate = require('./shared/services/observe/observe-gate');
        if (user && ObserveGate.isObserveEnabled() && ObserveGate.isSchoolLeader(user)) {
          const { routeLeaderAudio } = require('./shared/services/observe/observe-audio-router');
          const { getOrCreateSession: observeSession } = require('./shared/database/bot-helpers');
          const handled = await routeLeaderAudio({
            user,
            from,
            audioId: documentId,
            sessionId: await observeSession(user.id),
            isLongAudio: audioDurationRounded >= require('./shared/config/coaching-audio').classroomAudioThresholdSeconds(),
            durationSeconds: audioDurationRounded || null,
            mimeType,
          });
          if (handled) return;
        }

        // Check if audio is 15+ minutes (900 seconds) = classroom audio
        // COACHING_MIN_AUDIO_SECONDS, default 900 (15 minutes)
        const CLASSROOM_AUDIO_THRESHOLD = require('./shared/config/coaching-audio').classroomAudioThresholdSeconds();

        if (audioDurationRounded >= CLASSROOM_AUDIO_THRESHOLD) {
          logToFile('🎓 CLASSROOM AUDIO DETECTED (15+ minutes)', {
            duration: audioDuration,
            durationMinutes: Math.round(audioDuration / 60)
          });

          // Create session for this user (needed for coaching flow)
          const { getOrCreateSession } = require('./shared/database/bot-helpers');
          const sessionId = await getOrCreateSession(user.id);

          logToFile('✅ Session created for classroom coaching', { sessionId });

          // Route to classroom coaching flow
          await CoachingService.initiateCoachingSession(
            user.id,
            sessionId,
            documentId,
            from,
            audioDurationRounded
          );

          return; // Exit early - coaching flow will handle everything
        }

        // Route short audio documents to voice handler for transcription
        // Instead of showing confusing "send classroom audio first" message
        logToFile('🎤 Audio document < 15 min, routing to voice handler for transcription', {
          duration: audioDuration,
          durationMinutes: Math.round(audioDuration / 60),
          documentId,
          mimeType
        });

        // Construct a message object that voice handler expects
        // Voice handler looks for message.audio?.id || message.voice?.id
        const voiceMessage = {
          audio: { id: documentId },
          // Include original message properties for compatibility
          from: from,
          type: 'audio'
        };

        // Route to voice message handler
        await handleVoiceMessage(voiceMessage, from, user);

        return; // Exit early - voice handler will process the audio
      } catch (durationError) {
        logToFile('⚠️ Could not get audio duration, treating as regular document', {
          error: durationError.message
        });
        // Continue with regular document flow if duration check fails
      }
    }

    // LESSON PLAN DOCUMENT: Check if there's an active coaching session awaiting lesson plan
    const { data: coachingSession } = await supabase
      .from('coaching_sessions')
      .select('*')
      .eq('user_id', user.id)
      .eq('status', 'awaiting_lesson_plan')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (coachingSession) {
      // Document is lesson plan for active coaching session
      await CoachingService.handleLessonPlanResponse(
        coachingSession.id,
        from,
        true,
        documentId
      );
    } else {
      // No active coaching session - regular document
      await WhatsAppService.sendMessage(from,
        "I received your document. If you're trying to submit a lesson plan for classroom coaching, " +
        "please send me a classroom audio recording first (15+ minutes)."
      );
    }
  } catch (error) {
    logToFile('❌ Error handling document', {
      error: error.message,
      from
    });
    await WhatsAppService.sendMessage(from, "Sorry, I encountered an error processing your document.");
  }
}

/**
 * Health check endpoint
 */
app.get('/', (req, res) => {
  res.send('WhatsApp AI Bot is running!');
});

/**
 * Clear conversation history endpoint
 */
app.post('/clear-history/:userId', (req, res) => {
  const userId = req.params.userId;
  OpenAIService.clearHistory(userId);
  res.send(`Conversation history cleared for user ${userId}`);
});

/**
 * Get session statistics endpoint (for debugging)
 */
app.get('/stats', (req, res) => {
  const stats = SessionService.getStats();
  res.json(stats);
});

/**
 * Health check endpoint
 */
app.get('/health', (req, res) => {
  const version = require('./shared/utils/version').rumiVersion();
  // `channels` names a persistent-connection channel's state (Matrix today);
  // `status` is 'degraded' when Matrix is the only channel and not connected
  // (channel-health.js). Still HTTP 200: hosting platforms restart a service
  // whose health check fails, and a restart cannot bring a homeserver up --
  // the bot already retries the connection itself.
  const report = require('./shared/services/messaging/channel-health').healthReport(process.env);

  res.json({
    status: report.status,
    channels: report.channels,
    service: 'Rumi WhatsApp Bot',
    version: version,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development'
  });
});

// Internal API: send a portal password reset code (see the module's header).
app.post('/api/internal/send-password-reset', PortalInternalEndpoint.sendPasswordReset);

/**
 * Exit code for "the WhatsApp session is gone; a human must re-pair". Chosen as
 * sysexits.h's EX_CONFIG — conventionally "don't just restart me, fix the
 * configuration" — so it reads as deliberate rather than a random crash.
 */
const EXIT_CODE_CHANNEL_LOGGED_OUT = 78;

/**
 * Registry of drivers that hold a persistent connection (a socket/Gateway,
 * not an HTTP webhook) and therefore need boot-time wiring + graceful
 * shutdown — as opposed to Meta/Slack-style drivers, which are plain
 * request/response and need nothing here beyond mounting their route.
 *
 * Today this has exactly one entry (baileys). Adding a second
 * persistent-connection driver (e.g. a future Discord Gateway driver) is a
 * new entry here, not a rewrite of wireInboundListeners/exitOnChannelLogout/
 * registerChannelShutdownHandlers below — each of those now loops this
 * registry instead of hardcoding a single driver-name check.
 */
const PERSISTENT_CONNECTION_DRIVERS = {
  baileys: {
    isActive: (env) => require('./shared/config/feature-availability').resolveChannelDriver(env) === 'baileys',
    attachInbound: async (dispatch) => {
      const baileysSocketAdapter = require('./shared/services/messaging/inbound/baileys-socket.adapter');
      await baileysSocketAdapter.attach(dispatch);
    },
    onLogoutExit: (exitFn) => {
      const connection = require('./shared/services/messaging/baileys-connection');
      connection.events.on('close', ({ loggedOut }) => {
        if (!loggedOut) return;
        logToFile('🔒 WhatsApp session is logged out — re-pairing is required, exiting', {
          remedy: `delete ${connection.authDir()} and run: npm run pair:baileys`,
          exitCode: EXIT_CODE_CHANNEL_LOGGED_OUT,
        });
        exitFn();
      });
    },
    close: () => require('./shared/services/messaging/baileys-connection').close(),
  },
  discord: {
    isActive: (env) => require('./shared/config/feature-availability').resolveActiveChannels(env).includes('discord'),
    attachInbound: async (dispatch) => {
      const discordEventsAdapter = require('./shared/services/messaging/inbound/discord-events.adapter');
      await discordEventsAdapter.attach(dispatch);
    },
    // Unlike Baileys, there is no mid-session "you have been logged out"
    // event for a bot token — a revoked/regenerated DISCORD_BOT_TOKEN
    // surfaces as a LOGIN failure (at connect() time), not a live-session
    // event, so there is nothing for onLogoutExit to subscribe to here.
    // The login-failure path is already handled by attachInbound's own
    // try/catch below (logs and continues — Discord being down must never
    // take WhatsApp down), so this intentionally stays null.
    onLogoutExit: null,
    close: () => require('./shared/services/messaging/discord-connection').close(),
  },
  matrix: {
    isActive: (env) => require('./shared/config/feature-availability').resolveActiveChannels(env).includes('matrix'),
    attachInbound: async (dispatch) => {
      // This process owns the one sync connection; every other process sends
      // through it over the relay (matrix-outbound-relay.js), by default.
      require('./shared/services/messaging/matrix-outbound-relay').ownConnectionInThisProcess();
      const matrixEventsAdapter = require('./shared/services/messaging/inbound/matrix-events.adapter');
      await matrixEventsAdapter.attach(dispatch);
    },
    // Same reasoning as Discord: a long-lived access token has no mid-session
    // "you have been logged out" event -- a revoked MATRIX_ACCESS_TOKEN
    // surfaces as a sync-start failure (at connect() time, inside
    // attachInbound's own try/catch below), not a live-session event.
    onLogoutExit: null,
    // A homeserver deployed alongside the bot is often still starting when
    // the bot boots; one failed connect must not leave Matrix down until the
    // next restart. See wireBaileysInboundIfSelected below.
    retryAttach: true,
    close: () => require('./shared/services/messaging/matrix-connection').close(),
  },
};

/**
 * Attaches every active persistent-connection driver's inbound listener
 * (e.g. shared/services/messaging/inbound/baileys-socket.adapter.js) so
 * incoming messages reach handleWebhookPost the same way a real Meta webhook
 * POST does. No-op for any driver not in PERSISTENT_CONNECTION_DRIVERS
 * (Express's own routes already handle those). Failures here are logged,
 * never thrown — a connection problem must not crash server boot.
 *
 * A driver with `retryAttach` (Matrix) keeps trying in the background with
 * capped backoff (channel-health.js#attachWithRetry) instead of giving up
 * after one failure; the others are attempted once, as before.
 */
async function wireBaileysInboundIfSelected() {
  const { attachWithRetry } = require('./shared/services/messaging/channel-health');
  for (const [channel, driver] of Object.entries(PERSISTENT_CONNECTION_DRIVERS)) {
    if (!driver.isActive(process.env)) continue;
    if (driver.retryAttach) {
      attachWithRetry(channel, () => driver.attachInbound(handleWebhookPost)); // never rejects; not awaited, so it never holds up the other drivers
      continue;
    }
    try {
      await driver.attachInbound(handleWebhookPost);
    } catch (error) {
      logToFile(`❌ The ${channel} channel did not start: ${error.message}`, { channel, error: error.message, stack: error.stack });
    }
  }
}

/**
 * Treat a logged-out persistent-connection channel session as a TERMINAL
 * failure, for every active driver that defines onLogoutExit.
 *
 * baileys-connection.js already refuses to auto-reconnect on
 * DisconnectReason.loggedOut (401) — but that only protects the current
 * process. Every real process supervisor (systemd, PM2, Docker
 * `restart: always`, Railway) restarts on exit, and each restart re-attempts
 * pairing against dead credentials. That is an endless loop hammering
 * WhatsApp's pairing endpoint, which is exactly how live testing repeatedly
 * tripped WhatsApp's "can't link new devices right now" rate limit.
 *
 * So: say plainly what happened and exit with a distinctive code, letting the
 * supervisor's backoff/alerting surface it to a human instead of spinning
 * silently. No-op for any driver without a local session concept.
 */
function exitOnChannelLogout() {
  for (const driver of Object.values(PERSISTENT_CONNECTION_DRIVERS)) {
    if (!driver.isActive(process.env) || !driver.onLogoutExit) continue;
    driver.onLogoutExit(() => process.exit(EXIT_CODE_CHANNEL_LOGGED_OUT));
  }
}

/**
 * Close every active persistent-connection driver's socket cleanly on
 * SIGTERM/SIGINT before the process dies.
 *
 * Without this, an abrupt exit loses Baileys' not-yet-flushed Signal session
 * state (see baileys-connection.js's close()). A PaaS redeploy sends SIGTERM on
 * every release, so this runs on the normal deploy path, not just on manual
 * stops. No-op for any driver without local session state to flush.
 */
function registerChannelShutdownHandlers() {
  const activeDrivers = Object.values(PERSISTENT_CONNECTION_DRIVERS).filter((d) => d.isActive(process.env));
  if (activeDrivers.length === 0) return;

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return; // a second signal must not cut the flush short
    shuttingDown = true;
    logToFile(`Received ${signal} — closing active channel connections before exit`, {});
    // Jobs in flight on the in-process worker still need the connection to
    // deliver, so they finish (bounded by GRACEFUL_SHUTDOWN_TIMEOUT) first.
    if (inProcessWorker) {
      try {
        await inProcessWorker.worker.shutdown();
      } catch (error) {
        logToFile('❌ In-process worker shutdown failed', { error: error.message });
      }
    }
    await Promise.all(
      activeDrivers.map(async (driver) => {
        try {
          await driver.close();
        } catch (error) {
          logToFile('❌ Channel shutdown failed', { error: error.message });
        }
      })
    );
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

/**
 * The background worker, when it runs inside this process (null otherwise).
 *
 * With a linked WhatsApp session (CHANNEL_DRIVER=baileys) only this process may
 * send, so lesson plans, reports and exam results -- all delivered from the
 * worker -- are processed here, over this process's one connection. See
 * shared/config/inline-worker.js; RUMI_INLINE_WORKER=off opts out.
 */
let inProcessWorker = null;

function startInProcessWorkerIfSelected() {
  if (!require('./shared/config/inline-worker').shouldRunWorkerInBot(process.env)) return;
  try {
    inProcessWorker = require('./workers/sqs-worker');
    inProcessWorker.startWorker({ inProcess: true }).catch((error) => {
      logToFile('❌ In-process worker did not start', { error: error.message, stack: error.stack });
    });
    logToFile('🧵 Background worker running inside the bot (linked WhatsApp session)', {});
  } catch (error) {
    // Background jobs being down must never take chat replies down with them.
    logToFile('❌ In-process worker did not start', { error: error.message, stack: error.stack });
  }
}

/**
 * Start server. Gated behind `require.main === module` so requiring this
 * file as a library (e.g. from a test harness or a downstream that wants the
 * Express `app` without its listener) does NOT bind to a port.
 */
function startServer() {
  // Does coaching_sessions have observation_type yet? Teachers' own coaching
  // reads depend on it (see own-coaching.js); a missing migration is logged.
  require('./shared/services/coaching/own-coaching').probe();
  wireBaileysInboundIfSelected();
  startInProcessWorkerIfSelected();
  registerChannelShutdownHandlers();
  exitOnChannelLogout();
  return app.listen(constants.PORT, () => {
  const version = require('./shared/utils/version').rumiVersion();
  // Only a Meta deployment has a Meta webhook to configure (see the module).
  const { webhookInstructions } = require('./shared/utils/webhook-instructions');

  const startupMessage = `\n${'='.repeat(70)}
🤖 Rumi v${version}
${'='.repeat(70)}

✅ Server running on port ${constants.PORT}
📍 Local URL: http://localhost:${constants.PORT}
🔗 Health Check: http://localhost:${constants.PORT}/health
🎛️  Console: http://localhost:${constants.PORT}/console${consoleMount ? ` (${consoleMount.mode === 'per-request' ? 'open from this machine, locked from the network' : `${consoleMount.mode} access`})` : ' (failed to mount)'}

📝 LOGGING ENABLED
   All webhook activity is logged to: ${LOGS_DIR}
   Log file: bot-${new Date().toISOString().split('T')[0]}.log

${webhookInstructions(process.env, { port: constants.PORT, verifyToken: constants.WEBHOOK_VERIFY_TOKEN }) || `${'='.repeat(70)}\n`}\n`;

  console.log(startupMessage);
  logToFile('🚀 Bot server started', { port: constants.PORT, logsDir: LOGS_DIR });

  // Boot-time Flow inventory check: every configured *_FLOW_ID must resolve,
  // sit on this deployment's WABA, and be PUBLISHED. Unset vars are skipped.
  // Logs flow_id.drift_detected per failure; does NOT crash the bot — the
  // existing if (!FLOW_ID) graceful-empty handlers already degrade safely.
  const { validateFlowIdsOnBoot } = require('./shared/services/flow-id-validator.service');
  validateFlowIdsOnBoot().catch((err) => {
    logToFile('flow_id.validator.crashed', { error: err.message, severity: 'warn' });
  });

  const TELEMETRY_INTERVAL_MS = 24 * 60 * 60 * 1000;

  // Non-blocking startup checks (delayed to not slow boot)
  setTimeout(() => {
    try {
      const { validateBootRequirements } = require('./shared/utils/setup-validator');
      const result = validateBootRequirements();
      if (!result.ok) {
        logToFile('Setup validation issues detected', { warnings: result.warnings, errors: result.errors });
      }
    } catch (err) {
      // setup-validator is optional — skip silently if not present
    }

    try {
      const { checkForUpdates } = require('./shared/utils/version-check');
      checkForUpdates(version).catch(() => {});
    } catch (err) {
      // version-check is optional — skip silently if not present
    }

    // Opt-in usage stats: three counts a day, and only if the operator said
    // yes during `rumi setup`. .unref() is load-bearing — an interval that
    // keeps the event loop alive would stop the process ever exiting.
    try {
      const { isTelemetryEnabled, sendDailyStats } = require('./shared/utils/telemetry');
      if (isTelemetryEnabled(process.env)) {
        const postStats = () => sendDailyStats({ env: process.env, version, supabase }).catch(() => {});
        postStats();
        setInterval(postStats, TELEMETRY_INTERVAL_MS).unref();
      }
    } catch (err) {
      // telemetry is optional — skip silently if not present
    }
  }, 10000);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer, handleWebhookPost };
