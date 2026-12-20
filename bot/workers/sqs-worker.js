/**
 * AWS SQS Coaching Worker
 * Replaces PostgreSQL queue with AWS SQS for better scalability
 * Updated: Dec 24, 2025 - Added video_generation job type
 *
 * Features:
 * - AWS SQS long polling (efficient message retrieval)
 * - Concurrent job processing (3 jobs per worker)
 * - Automatic retry with DLQ (dead letter queue)
 * - Graceful shutdown handling
 * - Health check endpoint
 * - Monitoring and metrics
 *
 * Job Types Processed:
 * 1. transcription - Audio transcription via Soniox (30-60s)
 * 2. analysis - Pedagogical analysis via GPT-5 mini (20-40s)
 * 3. report_generation - Report + voice generation via Gamma/ElevenLabs (60-120s)
 * 4. lesson_plan_generation - Lesson plan/presentation via Gamma (60-180s)
 * 5. lesson_plan_extraction - Extract text from uploaded lesson plans
 * 6. video_generation - Educational video via Kie.ai + FFmpeg (10-12 min)
 * 7. exam_grading - Exam checking with OCR + GPT grading (5-10 min)
 * 8. observe_debrief - A coach's debrief recording → coach-the-coach feedback
 *
 * Advantages over PostgreSQL queue:
 * - No database polling (reduces DB load by 90%)
 * - Better horizontal scaling (add more workers)
 * - Built-in retry and DLQ
 * - 5x lower latency (100ms vs 500ms)
 * - Fully managed service
 */

// Structured logging - must be first to capture all console.log calls
const { runWithCorrelation, generateCorrelationId } = require('../shared/utils/structured-logger');

require('dotenv').config();
// The bot process owns the Matrix sync connection (and its E2EE crypto store);
// this worker sends to Matrix teachers through it rather than opening a second
// one -- see shared/services/messaging/matrix-outbound-relay.js. Must run before
// any job can reach the messaging layer. A no-op for deployments without Matrix.
// Only as its own process: inside the bot (Baileys, see inline-worker.js) the bot
// owns that connection, and relay mode is already the default everywhere else.
if (require.main === module) {
  require('../shared/services/messaging/matrix-outbound-relay').useRelayForThisProcess();
}

// The operator's RUMI_FEATURE_* switches, as the bot loads them: a job for a
// feature switched off after it was queued is not run (see testpaper.worker).
require('../shared/config/feature-availability').overrides.load(process.env);
const supabase = require('../shared/config/supabase');
const { logToFile } = require('../shared/utils/logger');
const SQSQueueService = require('../shared/services/queue');
const ModelBudget = require('../shared/services/limits/model-budget');
const CoachingService = require('../shared/services/coaching-orchestrator.service');
const LessonPlanExtractionWorker = require('./lesson-plan-extraction.worker');
const LessonPlanGenerationWorker = require('./lesson-plan-generation.worker');
const VideoGenerationWorker = require('./video-generation.worker');
const ExamGradingWorker = require('./exam-grading.worker');
const { withJobTyping } = require('../shared/services/messaging/job-typing');
const os = require('os');

// Configuration
// Issue #43 Phase 2: Include RAILWAY_REPLICA_ID for parallel worker identification
const REPLICA_ID = process.env.RAILWAY_REPLICA_ID || 'local';
const WORKER_ID = `sqs-worker-${os.hostname()}-${process.pid}-${REPLICA_ID}`;
const CONCURRENCY_PER_WORKER = parseInt(process.env.SQS_WORKER_CONCURRENCY || '3');
const POLL_INTERVAL_MS = parseInt(process.env.SQS_POLL_INTERVAL || '100'); // Short poll between batches
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = parseInt(process.env.GRACEFUL_SHUTDOWN_TIMEOUT || '30000');

/**
 * SQS Coaching Worker Class
 * Processes coaching jobs from AWS SQS queue
 */
class SQSCoachingWorker {
  constructor(workerId) {
    this.workerId = workerId;
    this.activeJobs = new Map(); // Map of receiptHandle -> Promise
    this.isShuttingDown = false;
    this.isRunning = false;
    this.stats = {
      jobsProcessed: 0,
      jobsSucceeded: 0,
      jobsFailed: 0,
      messagesDeleted: 0,
      messagesRequeued: 0,
      startTime: new Date(),
      lastJobTime: null
    };
  }

  /**
   * Start the worker main loop
   */
  async start() {
    logToFile(`🚀 SQS Coaching Worker ${this.workerId} starting`, {
      concurrency: CONCURRENCY_PER_WORKER,
      pollInterval: POLL_INTERVAL_MS,
      pid: process.pid,
      hostname: os.hostname(),
      replicaId: REPLICA_ID  // Issue #43 Phase 2: Track parallel worker replicas
    });

    this.isRunning = true;

    // Main processing loop
    while (!this.isShuttingDown) {
      try {
        // Only fetch new jobs if we have capacity
        const availableSlots = CONCURRENCY_PER_WORKER - this.activeJobs.size;

        if (availableSlots > 0) {
          await this.processNextBatch(availableSlots);
        } else {
          logToFile('Worker at max capacity, waiting...', {
            workerId: this.workerId,
            activeJobs: this.activeJobs.size,
            maxConcurrency: CONCURRENCY_PER_WORKER
          });
        }

        // Small delay between batches
        await this.sleep(POLL_INTERVAL_MS);

      } catch (error) {
        logToFile('❌ Error in worker main loop', {
          workerId: this.workerId,
          error: error.message,
          stack: error.stack
        });

        // Don't backoff here - SQS long polling handles this
        await this.sleep(1000);
      }
    }

    // Wait for active jobs to complete during shutdown
    await this.waitForActiveJobs();

    logToFile(`✅ SQS Worker ${this.workerId} stopped gracefully`, {
      stats: this.stats
    });

    this.isRunning = false;
  }

  /**
   * Process a batch of jobs from SQS
   * Uses long polling for efficiency
   * Polls both main queue and dedicated video queue (if configured)
   */
  async processNextBatch(maxMessages) {
    try {
      // Poll main + (optional) video + (optional) quiz queues in parallel.
      const hasVideoQueue = !!process.env.SQS_VIDEO_QUEUE_URL;
      // BullMQ always routes quiz_* jobs to its own quiz queue (see
      // bullmq-queue.service queueJob), so it is polled with or without
      // SQS_QUIZ_QUEUE_URL; on SQS they ride the main queue unless it is set.
      const hasQuizQueue = !!process.env.SQS_QUIZ_QUEUE_URL
        || String(process.env.QUEUE_DRIVER || '').toLowerCase() === 'bullmq';

      // Reserve 1 slot for each dedicated queue that's configured.
      const dedicated = (hasVideoQueue ? 1 : 0) + (hasQuizQueue ? 1 : 0);
      const mainQueueSlots = dedicated ? Math.max(1, maxMessages - dedicated) : maxMessages;

      // Poll queues in parallel
      const pollPromises = [
        SQSQueueService.receiveJobs(mainQueueSlots)
      ];
      if (hasVideoQueue) pollPromises.push(SQSQueueService.receiveVideoJobs(1));
      if (hasQuizQueue) pollPromises.push(SQSQueueService.receiveQuizJobs(1));

      const results = await Promise.all(pollPromises);
      const mainJobs = results[0] || [];
      let idx = 1;
      const videoJobs = hasVideoQueue ? (results[idx++] || []) : [];
      const quizJobs = hasQuizQueue ? (results[idx++] || []) : [];

      // Mark jobs with their source queue for proper completion
      mainJobs.forEach(job => { job.sourceQueue = 'main'; });
      videoJobs.forEach(job => { job.sourceQueue = 'video'; });
      quizJobs.forEach(job => { job.sourceQueue = 'quiz'; });

      const allJobs = [...mainJobs, ...videoJobs, ...quizJobs];

      if (allJobs.length === 0) {
        // No jobs available (normal - SQS long polling will wait)
        return;
      }

      logToFile('📥 Received batch from SQS', {
        workerId: this.workerId,
        batchSize: allJobs.length,
        mainQueueJobs: mainJobs.length,
        videoQueueJobs: videoJobs.length,
        jobTypes: allJobs.map(j => j.body.jobType),
        usingDedicatedVideoQueue: hasVideoQueue
      });

      // Process each job concurrently
      for (const job of allJobs) {
        this.processJob(job);
      }

    } catch (error) {
      logToFile('❌ Error processing batch', {
        workerId: this.workerId,
        error: error.message
      });
    }
  }

  /**
   * Process a single job
   * Non-blocking - runs in background
   */
  processJob(job) {
    const { receiptHandle, body, sourceQueue } = job;
    const { sessionId, jobType, payload, correlationId: incomingCorrelationId } = body;

    // Use correlation ID from message or generate new one
    const correlationId = incomingCorrelationId || generateCorrelationId();

    logToFile('📋 Job claimed from SQS', {
      workerId: this.workerId,
      replicaId: REPLICA_ID,
      messageId: job.messageId,
      sessionId,
      jobType,
      correlationId,
      sourceQueue: sourceQueue || 'main'
    });

    // Create job promise wrapped with correlation context
    // All logs within the job will automatically include correlationId
    // A job whose model budget runs out mid-way tells its teacher "busy" once
    // instead of its own failure message (limits/model-budget.js).
    const recipient = (payload && (payload.from || payload.to || payload.phoneNumber || payload.phone)) || null;
    const jobPromise = runWithCorrelation(correlationId, async () => {
      // A teacher on Matrix waiting on this job sees "Rumi is typing…" while it runs; a job the
      // model budget refuses never starts, so it shows no typing.
      return ModelBudget.guard(recipient, () => withJobTyping(jobType, payload, () => this.executeJob(sessionId, jobType, payload, receiptHandle, sourceQueue, body)), {
        send: (to, text) => WhatsAppService.sendMessage(to, text),
      })
        .then(async () => {
          // Job succeeded - delete from queue using correct completion method
          if (sourceQueue === 'video') {
            await SQSQueueService.completeVideoJob(receiptHandle);
          } else if (sourceQueue === 'quiz') {
            await SQSQueueService.completeQuizJob(receiptHandle);
          } else {
            await SQSQueueService.completeJob(receiptHandle);
          }
          this.stats.jobsSucceeded++;
          this.stats.messagesDeleted++;

          logToFile('✅ Job completed and removed from queue', {
            workerId: this.workerId,
            replicaId: REPLICA_ID,
            sessionId,
            jobType,
            sourceQueue: sourceQueue || 'main'
          });
        })
        .catch(async (error) => {
          // Job failed
          await this.handleJobFailure(job, error);
          await SQSQueueService.failJob(receiptHandle, error);
          this.stats.jobsFailed++;

          logToFile('❌ Job failed', {
            workerId: this.workerId,
            replicaId: REPLICA_ID,
            sessionId,
            jobType,
            error: error.message
          });
        })
        .finally(() => {
          // Remove from active jobs
          this.activeJobs.delete(receiptHandle);
          this.stats.lastJobTime = new Date();
        });
    });

    // Add to active jobs
    this.activeJobs.set(receiptHandle, jobPromise);
    this.stats.jobsProcessed++;
  }

  /**
   * Execute a job based on its type
   * @param {string} sessionId - Session or request ID
   * @param {string} jobType - Type of job
   * @param {object} payload - Job payload
   * @param {string} receiptHandle - SQS receipt handle
   * @param {string} sourceQueue - Source queue ('main' or 'video')
   */
  async executeJob(sessionId, jobType, payload, receiptHandle, sourceQueue = 'main', body = null) {
    logToFile(`🔄 Executing ${jobType} job`, {
      workerId: this.workerId,
      sessionId,
      jobType,
      sourceQueue
    });

    switch (jobType) {
      case 'inbound_message':
      case 'inbound_envelope': {
        const InboundMessageWorker = require('./inbound-message.worker');
        const envelope = (body && body.payload) ? body.payload : payload;
        await InboundMessageWorker.process(envelope, {
          sessionId,
          receiptHandle,
          sourceQueue
        });
        break;
      }

      case 'transcription':
        // Check if we need more time (transcription can be long)
        // Extend timeout to 20 minutes if audio is > 10 minutes
        if (payload.duration && payload.duration > 600) {
          await SQSQueueService.extendJobTimeout(receiptHandle, 1200); // 20 min
        }
        await CoachingService.processTranscription(sessionId, payload);
        break;

      case 'analysis':
        await CoachingService.processAnalysis(sessionId, payload);
        break;

      case 'lesson_plan_extraction':
        await LessonPlanExtractionWorker.process({
          coachingSessionId: sessionId,
          ...payload
        });
        break;

      case 'lesson_plan_generation':
        // Lesson plan generation via Gamma API (can take 1-3 minutes)
        await SQSQueueService.extendJobTimeout(receiptHandle, 600); // 10 min
        await LessonPlanGenerationWorker.process(payload);
        break;

      case 'report_generation':
        // Report generation can be slow (Gamma API + voice generation)
        // This step includes: enhancing analysis, generating PDF/Gamma report,
        // creating voice debrief, and sending all results to user
        await SQSQueueService.extendJobTimeout(receiptHandle, 1200); // 20 min
        await CoachingService.generateReport(sessionId, payload);
        break;

      case 'video_generation':
        // Video generation takes 10-12 minutes
        // Pipeline: Script → TTS → Images → Videos → Assembly
        // Use correct queue for timeout extension
        if (sourceQueue === 'video') {
          await SQSQueueService.extendVideoJobTimeout(receiptHandle, 900); // 15 min
        } else {
          await SQSQueueService.extendJobTimeout(receiptHandle, 900); // 15 min
        }
        await VideoGenerationWorker.process(payload);
        break;

      case 'exam_grading':
        // Exam grading with OCR + GPT (can take 5-10 minutes)
        await SQSQueueService.extendJobTimeout(receiptHandle, 720); // 12 min
        await ExamGradingWorker.process(payload);
        break;

      case 'pic_lp_kieai_generation': {
        // Pic-to-LP via Kie.ai. English ~80s typical; Urdu/Sindhi/Punjabi
        // ~4 min typical, up to 7 min at peak. 12-min extension covers both.
        await SQSQueueService.extendJobTimeout(receiptHandle, 720); // 12 min
        const PicLpKieaiWorker = require('./pic-lp-kieai.worker');
        await PicLpKieaiWorker.process(payload);
        break;
      }

      case 'homework_bundle_generation': {
        // One job = one (grade × subject) group: R2 fetch + pdf-lib merge +
        // WhatsApp document send. 5-min extension covers a 12-chapter bundle.
        await SQSQueueService.extendJobTimeout(receiptHandle, 300);
        const HomeworkBundleWorker = require('./homework-bundle.worker');
        await HomeworkBundleWorker.process(payload);
        break;
      }

      // Quiz jobs (v2 envelope with body.groupId). Producers enqueue via
      // SQSQueueService.queueJob(); each handler in quiz-job-handler does a
      // cancel-flag check, an optional cascade re-queue (quiz_report/quiz_expire),
      // then the work. Returns { ok } or { skipped } — either way we ack.
      case 'quiz_report': {
        // PDF render + R2 upload + WhatsApp send (up to ~10 min worst case).
        if (sourceQueue === 'quiz') {
          await SQSQueueService.extendQuizJobTimeout(receiptHandle, 600);
        } else {
          await SQSQueueService.extendJobTimeout(receiptHandle, 600);
        }
        const QuizJobHandler = require('./quiz-job-handler');
        await QuizJobHandler.handleQuizReport(this._buildQuizBody(body));
        break;
      }
      case 'quiz_expire': {
        const QuizJobHandler = require('./quiz-job-handler');
        await QuizJobHandler.handleQuizExpire(this._buildQuizBody(body));
        break;
      }
      // Video-quiz class report. `quiz_video_report` is distinct from
      // 'quiz_report' on purpose — sharing a dedup key with the parent quiz
      // report would let one silently swallow the other. Keyed on the share
      // code, not the quiz: one quiz can be shared by many teachers, and each
      // gets her own class's results. The `quiz_` prefix routes it to the
      // STANDARD quiz queue, which honours DelaySeconds; the FIFO main queue
      // silently drops delays and the "next morning" report would fire
      // immediately. The legacy name is still consumed for in-flight messages.
      case 'quiz_video_report':
      case 'video_quiz_report': {
        const VideoQuizReport = require('../shared/services/quiz/video-quiz-report.service');
        // v2 envelope: the scheduler's fields live under body.payload, NOT at
        // the top level. Reading body.targetAt is what made the cascade a no-op.
        const jobPayload = (body && body.payload) ? body.payload : (payload || {});
        const shareCodeId = jobPayload.shareCodeId || body.referenceId || body.groupId;
        const targetAt = jobPayload.targetAt ? new Date(jobPayload.targetAt) : null;
        if (targetAt && targetAt > new Date()) {
          // Not morning yet. SQS DelaySeconds caps at 900s, so cascade —
          // the same pattern quiz_report uses to walk out to 12h.
          const wait = Math.min(900, Math.max(60,
            Math.floor((targetAt - Date.now()) / 1000)));
          await SQSQueueService.queueJob(shareCodeId, 'quiz_video_report',
            { shareCodeId, targetAt: jobPayload.targetAt }, {
              delaySeconds: wait,
              deduplicationId: `${shareCodeId}-quiz_video_report-${Date.now()}`,
            });
          break;
        }
        await VideoQuizReport.generate(shareCodeId, { reason: 'scheduled' });
        break;
      }
      case 'quiz_nudge': {
        const QuizJobHandler = require('./quiz-job-handler');
        await QuizJobHandler.handleQuizNudge(this._buildQuizBody(body));
        break;
      }
      case 'quiz_reminder': {
        const QuizJobHandler = require('./quiz-job-handler');
        await QuizJobHandler.handleQuizReminder(this._buildQuizBody(body));
        break;
      }

      case 'observe_debrief': {
        // A coach's recorded debrief conversation → coach-the-coach feedback.
        const ObserveDebrief = require('../shared/services/observe/observe-debrief.service');
        await ObserveDebrief.processDebriefRecording(sessionId, payload);
        break;
      }

      // Observe: the teacher's report (preview to the coach, delivery, or the
      // teacher's tap on the invite). It records its own delivery state and
      // tells the coach about failures, so it never throws for a send.
      case 'observe_teacher_report': {
        await SQSQueueService.extendJobTimeout(receiptHandle, 300); // hero render + sends
        await require('../shared/services/observe/observe-send.service').processTeacherReport(sessionId, payload);
        break;
      }

      // Test papers (/testpaper): write or revise one version, then print and
      // send the paper + answer key. A long paper in a right-to-left script can
      // take a few minutes end to end, so the job gets ten.
      case 'testpaper_generate':
      case 'testpaper_revise': {
        await SQSQueueService.extendJobTimeout(receiptHandle, 600);
        const TestPaperWorker = require('./testpaper.worker');
        await TestPaperWorker.process({
          ...payload,
          action: jobType === 'testpaper_revise' ? 'revise' : 'generate',
        });
        break;
      }

      // Lesson quiz (a quiz written from the lesson a teacher taught or
      // planned). Same v2 envelope: the producer's fields live under
      // body.payload; the envelope groupId is the fallback id.
      case 'quiz_offer': {
        // Reads the coaching session, digests it, sends the offer. The lease
        // is never shortened below the queue's own receive lease (quiz 600 s,
        // main 900 s): a shorter one hands a slow digest to a second worker.
        if (sourceQueue === 'quiz') {
          await SQSQueueService.extendQuizJobTimeout(receiptHandle, 600);
        } else {
          await SQSQueueService.extendJobTimeout(receiptHandle, 900);
        }
        const TranscriptQuizOffer = require('../shared/services/quiz/transcript-quiz-offer.service');
        const p = (body && body.payload) ? body.payload : (payload || {});
        const coachingSessionId = p.coachingSessionId || (body && body.groupId);
        const offered = await TranscriptQuizOffer.processOffer(coachingSessionId, p);
        // No offer after all: the report's Trigger 3 and next-feature
        // suggestion, which it held back for this offer, run now (once).
        if (offered && offered.skipped) {
          const ReportGenerator = require('../shared/services/coaching/report-generator.service');
          await TranscriptQuizOffer.runReportFollowUps(coachingSessionId, p, ReportGenerator);
        }
        break;
      }
      case 'quiz_generate': {
        // Up to TRANSCRIPT_QUIZ_MAX_ATTEMPTS rounds of authoring, a blind
        // solve, figures, a PDF and three sends. 30 minutes, the same window
        // after which the step's run claim counts as dead
        // (TRANSCRIPT_QUIZ_STALE_MINUTES): a redelivery inside it exits.
        if (sourceQueue === 'quiz') {
          await SQSQueueService.extendQuizJobTimeout(receiptHandle, 1800);
        } else {
          await SQSQueueService.extendJobTimeout(receiptHandle, 1800);
        }
        const TranscriptQuizGenerate = require('../shared/services/quiz/transcript-quiz-generate.service');
        const p = (body && body.payload) ? body.payload : (payload || {});
        await TranscriptQuizGenerate.process(p.quizId || (body && body.groupId), p);
        break;
      }
      // The videos offer for a child who never answered the friend invite.
      // The handler re-reads the invite key and is a no-op when the invite was
      // answered meanwhile, so redelivery is harmless.
      case 'quiz_child_videos_offer': {
        const Invite = require('../shared/services/quiz/video-quiz-invite.service');
        const p = (body && body.payload) ? body.payload : (payload || {});
        if (p.phone) await Invite.offerVideosIfUnanswered(p.phone);
        break;
      }
      case 'quiz_nudge_teacher': {
        const p = (body && body.payload) ? body.payload : (payload || {});
        const quizId = p.quizId || (body && body.groupId);
        const TranscriptQuizNudge = require('../shared/services/quiz/transcript-quiz-nudge.service');
        // Two reasons to wait: the target has not arrived, or it has but the
        // hour is one we do not message teachers in (quiet hours). SQS caps
        // DelaySeconds at 900, so a long hold is a chain of short hops.
        const decision = TranscriptQuizNudge.nudgeDispatch({ targetAt: p.targetAt });
        // A FIFO queue (the main queue, when SQS_QUIZ_QUEUE_URL is unset) drops
        // DelaySeconds: every hop would come straight back, a tight loop until
        // the target. Never hop there; the nudge is dropped, said in the log.
        // (The BullMQ driver honours delays and has no honoursDelay.)
        if (decision.action === 'requeue' && typeof SQSQueueService.honoursDelay === 'function'
          && !SQSQueueService.honoursDelay('quiz_nudge_teacher')) {
          logToFile('⚠️ lesson quiz: nudge dropped, the queue cannot delay it (set SQS_QUIZ_QUEUE_URL)', {
            quizId, targetAt: decision.targetAt,
          }, 'warn');
          break;
        }
        if (decision.action === 'requeue') {
          await SQSQueueService.queueJob(quizId, 'quiz_nudge_teacher',
            { quizId, targetAt: decision.targetAt }, {
              delaySeconds: decision.delaySeconds,
              deduplicationId: `${quizId}-quiz_nudge_teacher-${Date.now()}`,
            });
          break;
        }
        await TranscriptQuizNudge.process(quizId);
        break;
      }

      default:
        throw new Error(`Unknown job type: ${jobType}`);
    }
  }

  /**
   * Build the body shape quiz-job-handler expects from either envelope.
   * v2.0 messages have body.groupId; v1.0 (legacy coaching/video) have
   * sessionId / videoRequestId. Aliasing here lets quiz job-types ride the
   * same worker without touching existing producers.
   */
  _buildQuizBody(body) {
    const b = body || {};
    return {
      groupId: b.groupId || b.sessionId || b.videoRequestId,
      payload: b.payload || {}
    };
  }

  /**
   * Handle job failure
   * SQS will automatically retry up to 3 times, then move to DLQ
   */
  async handleJobFailure(job, error) {
    const { receiptHandle, body } = job;
    const { sessionId, jobType } = body;

    try {
      logToFile('Handling job failure', {
        workerId: this.workerId,
        messageId: job.messageId,
        sessionId,
        jobType,
        error: error.message
      });

      // Skip DB update for lesson_plan_generation - it handles its own error state
      if (jobType === 'lesson_plan_generation') {
        logToFile('Lesson plan generation failure handled by worker', { sessionId });
        return;
      }

      // The observe jobs belong to an observation whose lesson pipeline already
      // succeeded: a failed debrief or report must never mark the session
      // 'failed'. Their own state lives in analysis_data (the send service owns
      // teacher_delivery and tells the coach), and the debrief retry sweep
      // re-queues a stuck recording.
      if (jobType === 'observe_debrief' || jobType === 'observe_teacher_report') {
        logToFile('Observe job failure left to its own retry path', { sessionId, jobType });
        return;
      }

      // Update coaching session with error
      const { error: updateError } = await supabase
        .from('coaching_sessions')
        .update({
          status: 'failed',
          error_message: error.message,
          error_stack: error.stack,
          updated_at: new Date().toISOString()
        })
        .eq('id', sessionId);

      if (updateError) {
        logToFile('Warning: Could not update session status', {
          sessionId,
          error: updateError.message
        });
      }

      // SQS will automatically retry the message (up to 3 times)
      // After 3 failures, it goes to DLQ
      // We can manually requeue for immediate retry if desired:

      // Option 1: Let SQS handle retry (recommended)
      // Do nothing - message visibility timeout will expire and it will be retried

      // Option 2: Manual requeue for immediate retry (not recommended)
      // await SQSQueueService.requeueJob(receiptHandle);
      // this.stats.messagesRequeued++;

      // For now, we let SQS handle it (Option 1)

    } catch (err) {
      logToFile('❌ Exception in handleJobFailure', {
        workerId: this.workerId,
        sessionId,
        error: err.message
      });
    }
  }

  /**
   * Initiate graceful shutdown
   */
  async shutdown() {
    logToFile(`🛑 Graceful shutdown initiated for worker ${this.workerId}`, {
      activeJobs: this.activeJobs.size
    });

    this.isShuttingDown = true;

    // Wait for active jobs to complete (with timeout)
    const shutdownPromise = this.waitForActiveJobs();
    const timeoutPromise = this.sleep(GRACEFUL_SHUTDOWN_TIMEOUT_MS);

    await Promise.race([shutdownPromise, timeoutPromise]);

    if (this.activeJobs.size > 0) {
      logToFile(`⚠️ Shutdown timeout reached with ${this.activeJobs.size} jobs still active`, {
        workerId: this.workerId
      });
      // Note: Uncompleted jobs will become visible again in SQS after visibility timeout
    }
  }

  /**
   * Wait for all active jobs to complete
   */
  async waitForActiveJobs() {
    if (this.activeJobs.size === 0) {
      return;
    }

    logToFile(`⏳ Waiting for ${this.activeJobs.size} active jobs to complete...`, {
      workerId: this.workerId
    });

    await Promise.allSettled(Array.from(this.activeJobs.values()));

    logToFile('✅ All active jobs completed', {
      workerId: this.workerId
    });
  }

  /**
   * Get worker statistics
   */
  getStats() {
    const uptime = new Date() - this.stats.startTime;
    return {
      workerId: this.workerId,
      isRunning: this.isRunning,
      isShuttingDown: this.isShuttingDown,
      activeJobs: this.activeJobs.size,
      maxConcurrency: CONCURRENCY_PER_WORKER,
      totalJobsProcessed: this.stats.jobsProcessed,
      jobsSucceeded: this.stats.jobsSucceeded,
      jobsFailed: this.stats.jobsFailed,
      messagesDeleted: this.stats.messagesDeleted,
      messagesRequeued: this.stats.messagesRequeued,
      successRate: this.stats.jobsProcessed > 0
        ? ((this.stats.jobsSucceeded / this.stats.jobsProcessed) * 100).toFixed(2) + '%'
        : 'N/A',
      uptimeSeconds: Math.round(uptime / 1000),
      lastJobTime: this.stats.lastJobTime,
      startTime: this.stats.startTime
    };
  }

  /**
   * Sleep helper
   */
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// ============================================================================
// MAIN EXECUTION
// ============================================================================

// Create worker instance
const worker = new SQSCoachingWorker(WORKER_ID);

/**
 * Process-level shutdown and crash handlers -- only when the worker is its own
 * process. Inside the bot (Baileys, see shared/config/inline-worker.js) they
 * would process.exit() before the bot flushed its WhatsApp session; the bot's
 * own shutdown calls worker.shutdown() instead.
 */
function installProcessHandlers() {
  process.on('SIGTERM', async () => {
    logToFile('Received SIGTERM signal');
    await worker.shutdown();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    logToFile('Received SIGINT signal');
    await worker.shutdown();
    process.exit(0);
  });

  process.on('uncaughtException', (error) => {
    logToFile('❌ UNCAUGHT EXCEPTION', {
      error: error.message,
      stack: error.stack
    });
    worker.shutdown().then(() => {
      process.exit(1);
    });
  });

  process.on('unhandledRejection', (reason, promise) => {
    logToFile('❌ UNHANDLED REJECTION', {
      reason: reason,
      promise: promise
    });
  });
}

// ============================================================================
// HEALTH CHECK ENDPOINT
// ============================================================================

const express = require('express');
const app = express();
const HEALTH_PORT = process.env.SQS_WORKER_HEALTH_PORT || 3200;

app.get('/health', async (req, res) => {
  const stats = worker.getStats();

  // Worker is healthy if it's running and not stuck
  const isHealthy = worker.isRunning && !worker.isShuttingDown;

  // Check if worker is stuck (no job processed in last 15 minutes)
  const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
  const isStuck = stats.lastJobTime && stats.lastJobTime < fifteenMinutesAgo;

  // Get queue metrics
  let queueMetrics = null;
  try {
    queueMetrics = await SQSQueueService.getQueueMetrics();
  } catch (error) {
    logToFile('Warning: Could not get queue metrics', { error: error.message });
  }

  res.status(isHealthy && !isStuck ? 200 : 503).json({
    status: isHealthy && !isStuck ? 'healthy' : 'unhealthy',
    worker: stats,
    queue: queueMetrics,
    isStuck: isStuck,
    timestamp: new Date().toISOString()
  });
});

app.get('/stats', (req, res) => {
  res.json(worker.getStats());
});

app.get('/queue-metrics', async (req, res) => {
  try {
    const metrics = await SQSQueueService.getQueueMetrics();
    res.json(metrics);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Root path for Railway healthcheck (railway.json uses healthcheckPath: "/")
app.get('/', (req, res) => {
  const isHealthy = worker.isRunning && !worker.isShuttingDown;
  res.status(isHealthy ? 200 : 503).json({ status: isHealthy ? 'ok' : 'unhealthy' });
});

// Readiness probe (for Railway/Kubernetes)
app.get('/ready', (req, res) => {
  const isReady = worker.isRunning && !worker.isShuttingDown;
  res.status(isReady ? 200 : 503).json({
    ready: isReady,
    timestamp: new Date().toISOString()
  });
});

function startHealthEndpoint() {
  return app.listen(HEALTH_PORT, () => {
    logToFile(`Health check endpoint listening on port ${HEALTH_PORT}`, {
      workerId: WORKER_ID,
    });
  });
}

// ============================================================================
// LESSON PLAN RECOVERY
// ============================================================================

const LessonPlanQueueService = require('../shared/services/lesson-plan-queue.service');
const WhatsAppService = require('../shared/services/whatsapp.service');

/**
 * Recover stale lesson plan requests
 * Re-queues requests that were stuck in 'processing' state
 * Called on startup AND periodically to catch jobs stuck after deployment
 */
async function recoverStaleLessonPlanRequests() {
  try {
    logToFile('Checking for stale lesson plan requests...');

    // Get requests stuck in processing for > 5 minutes (reduced from 10 to catch deployment issues faster)
    const staleRequests = await LessonPlanQueueService.getStaleRequests(5);

    if (staleRequests.length === 0) {
      logToFile('No stale lesson plan requests found');
      return;
    }

    logToFile(`Found ${staleRequests.length} stale lesson plan requests`, {
      requestIds: staleRequests.map(r => r.id)
    });

    for (const request of staleRequests) {
      // Re-check status to avoid race conditions with worker
      const currentRequest = await LessonPlanQueueService.getRequest(request.id);
      if (!currentRequest || currentRequest.status !== 'processing') {
        logToFile('Stale request no longer processing, skipping', {
          requestId: request.id,
          currentStatus: currentRequest?.status
        });
        continue;
      }

      if (request.retry_count >= 3) {
        // Max retries exceeded - send apology and mark failed
        logToFile('Stale request exceeded max retries, sending apology', {
          requestId: request.id,
          retryCount: request.retry_count
        });

        // Mark as failed FIRST to prevent race conditions
        await LessonPlanQueueService.markFailed(request.id, 'Exceeded max retries during recovery');

        try {
          const apologyMessages = {
            en: "I'm sorry, there was a problem creating your lesson plan. Please try again by sending your request one more time.",
            ur: "معذرت، آپ کا لیسن پلان بنانے میں مسئلہ ہوا۔ براہ کرم اپنی درخواست دوبارہ بھیج کر کوشش کریں۔",
            ar: "عذراً، حدثت مشكلة في إنشاء خطة درسك. يرجى المحاولة مرة أخرى بإرسال طلبك مرة أخرى.",
            es: "Lo siento, hubo un problema al crear tu plan de lección. Por favor intenta de nuevo enviando tu solicitud una vez más."
          };
          await WhatsAppService.sendMessage(
            request.phone_number,
            apologyMessages[request.language] || apologyMessages.en
          );
        } catch (msgError) {
          logToFile('Failed to send apology for stale request', { error: msgError.message });
        }
      } else {
        // Re-queue for processing
        await LessonPlanQueueService.requeueRequest(request);
        logToFile('Stale request re-queued', { requestId: request.id });
      }
    }

    logToFile(`Recovered ${staleRequests.length} stale lesson plan requests`);
  } catch (error) {
    logToFile('Error recovering stale lesson plan requests', {
      error: error.message,
      stack: error.stack
    });
  }
}

// ============================================================================
// VIDEO GENERATION RECOVERY (Issue #38)
// ============================================================================

/**
 * Recover stale video generation requests
 * Re-queues requests that were stuck in 'processing' state due to deployment
 * Issue #38: Video jobs lost during Railway deployments
 * Called on startup AND periodically to catch jobs stuck after deployment
 */
async function recoverStaleVideoRequests() {
  const MAX_RETRIES = 3;
  const STALE_THRESHOLD_MINUTES = 12; // Video gen takes ~10 min, so 12 min = definitely stale (reduced from 15)

  try {
    logToFile('Checking for stale video requests...');

    // Get video requests stuck in processing for > 12 minutes
    const staleThreshold = new Date(Date.now() - STALE_THRESHOLD_MINUTES * 60 * 1000).toISOString();

    const { data: staleRequests, error } = await supabase
      .from('video_requests')
      .select('id, user_id, topic, language, customization, style, retry_count, session_id, recipient_identifier')
      .eq('status', 'processing')
      .lt('started_at', staleThreshold);

    if (error) {
      logToFile('Error querying stale video requests', { error: error.message });
      return;
    }

    if (!staleRequests || staleRequests.length === 0) {
      logToFile('No stale video requests found');
      return;
    }

    logToFile(`Found ${staleRequests.length} stale video requests`, {
      requestIds: staleRequests.map(r => r.id)
    });

    for (const request of staleRequests) {
      const currentRetryCount = request.retry_count || 0;

      if (currentRetryCount >= MAX_RETRIES) {
        // Max retries exceeded - send apology and mark failed
        logToFile('Stale video request exceeded max retries, sending apology', {
          requestId: request.id,
          retryCount: currentRetryCount
        });

        try {
          // recipient_identifier (not users.phone_number) is the exact
          // channel this request originated on — a WhatsApp-only join would
          // misdeliver (or silently drop) this apology for a
          // Slack-originated request. See video-orchestrator.service.js
          // #startGeneration, which stores it.
          if (request.recipient_identifier) {
            const apologyMessages = {
              en: "I'm sorry, there was a problem creating your video about \"" + request.topic + "\". Please try again by sending /video.",
              ur: "معذرت، آپ کی ویڈیو \"" + request.topic + "\" بنانے میں مسئلہ ہوا۔ براہ کرم /video بھیج کر دوبارہ کوشش کریں۔",
              ar: "عذراً، حدثت مشكلة في إنشاء الفيديو عن \"" + request.topic + "\". يرجى المحاولة مرة أخرى بإرسال /video.",
              es: "Lo siento, hubo un problema al crear tu video sobre \"" + request.topic + "\". Por favor intenta de nuevo enviando /video."
            };
            await WhatsAppService.sendMessage(
              request.recipient_identifier,
              apologyMessages[request.language] || apologyMessages.en
            );
          }
        } catch (msgError) {
          logToFile('Failed to send apology for stale video request', { error: msgError.message });
        }

        // Mark as failed
        await supabase
          .from('video_requests')
          .update({
            status: 'failed',
            error_message: 'Exceeded max retries after deployment interruption',
            completed_at: new Date().toISOString()
          })
          .eq('id', request.id);

      } else {
        // Reset to pending and re-queue
        logToFile('Re-queuing stale video request', {
          requestId: request.id,
          topic: request.topic,
          previousRetryCount: currentRetryCount
        });

        // Update status to pending and increment retry count
        await supabase
          .from('video_requests')
          .update({
            status: 'pending',
            retry_count: currentRetryCount + 1,
            started_at: null  // Reset started_at so it doesn't look stale immediately
          })
          .eq('id', request.id);

        // Re-queue to dedicated video queue (or main queue if not configured)
        try {
          await SQSQueueService.queueVideoJob(
            request.id,
            'video_generation',
            {
              videoRequestId: request.id,
              userId: request.user_id,
              // Preserve `from` across the re-queue — video-generation.worker.js
              // reads it directly off the job data for the happy-path
              // completion message, and previously this re-queue silently
              // dropped it, so a video job re-queued after a restart could
              // never deliver its completion message at all.
              from: request.recipient_identifier,
              topic: request.topic,
              language: request.language,
              customization: request.customization,
              style: request.style
            }
          );

          logToFile('Stale video request re-queued to video queue', {
            requestId: request.id,
            usingDedicatedQueue: !!process.env.SQS_VIDEO_QUEUE_URL
          });
        } catch (sqsError) {
          logToFile('Failed to re-queue video request to SQS', {
            requestId: request.id,
            error: sqsError.message
          });
        }
      }
    }

    logToFile(`Recovered ${staleRequests.length} stale video requests`);
  } catch (error) {
    logToFile('Error recovering stale video requests', {
      error: error.message,
      stack: error.stack
    });
  }
}

// ============================================================================
// DEBRIEF RETRY SWEEP
// ============================================================================

const DEBRIEF_RETRY_INTERVAL_MS = 15 * 60 * 1000;
const DEBRIEF_RETRY_LOCK_TTL_S = 30 * 60;
const DEBRIEF_RETRY_TICK_CAP = 50;

function debriefRetryOff() {
  const v = String(process.env.OBSERVE_DEBRIEF_RETRY_OFF || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

/**
 * Re-queue debrief recordings whose transcription failed (a provider outage
 * outlasts the queue's own quick retries). The pure planner
 * (observe/debrief-retry-sweep.js) picks the rows; a per-row Redis lock keeps
 * replicas — and the previous tick — from double-queueing one; a per-attempt
 * phase makes each retry its own job (the queue dedups on session + type +
 * phase + the recording's nonce). OBSERVE_DEBRIEF_RETRY_OFF=true switches it off.
 */
async function runDebriefRetrySweep({ now = Date.now() } = {}) {
  if (debriefRetryOff()) return { off: true, scanned: 0, eligible: 0, queued: 0, skipped: 0 };
  const { selectDebriefsToRetry, MAX_AGE_DAYS } = require('../shared/services/observe/debrief-retry-sweep');
  const { TERMINAL_IN_FILTER } = require('../shared/services/observe/observe-terminal');
  const redisService = require('../shared/services/cache/railway-redis.service');
  const CoachingJobQueueService = require('../shared/services/coaching/coaching-job-queue.service');

  const cutoffIso = new Date(now - MAX_AGE_DAYS * 24 * 3600 * 1000).toISOString();
  const { data: rows, error } = await supabase
    .from('coaching_sessions')
    .select('id, debrief_status, created_at, observer_debrief:analysis_data->observer_debrief')
    .eq('debrief_status', 'pending')
    .not('status', 'in', TERMINAL_IN_FILTER)
    .not('observer_user_id', 'is', null)
    .not('analysis_data->observer_debrief->>audio_id', 'is', null)
    .is('analysis_data->observer_debrief->>transcript', null)
    .gte('created_at', cutoffIso)
    .order('created_at', { ascending: true })
    .limit(DEBRIEF_RETRY_TICK_CAP);
  if (error) {
    logToFile('❌ debrief retry sweep: query failed', { error: error.message });
    return { scanned: 0, eligible: 0, queued: 0, skipped: 0, error: error.message };
  }

  const reasons = {};
  const eligible = selectDebriefsToRetry(rows || [], now, {}, reasons);
  let queued = 0;
  let skipped = 0;
  for (const row of eligible) {
    const lock = await redisService.setNX(`debrief:retry:${row.id}`, String(now), DEBRIEF_RETRY_LOCK_TTL_S);
    if (!lock) { skipped++; continue; }
    try {
      const attempt = (Number(row.observer_debrief.attempts) || 0) + 1;
      await CoachingJobQueueService.queueObserveDebrief(row.id, {
        audioId: row.observer_debrief.audio_id,
        mimeType: row.observer_debrief.audio_mime || null,
        trigger: 'debrief_retry_sweep',
        attempt,
        phase: `retry-${attempt}`,
      });
      queued++;
    } catch (err) {
      skipped++;
      logToFile('❌ debrief retry sweep: queue failed for one row', { sessionId: row.id, error: err.message });
    }
  }
  const summary = {
    scanned: (rows || []).length, eligible: eligible.length, queued, skipped, mediaGone: Number(reasons.mediaGone) || 0,
  };
  if (summary.scanned) logToFile('🔁 debrief retry sweep', summary);
  return summary;
}

// ============================================================================
// START WORKER
// ============================================================================

logToFile('🚀 Starting SQS Coaching Worker', {
  workerId: WORKER_ID,
  nodeVersion: process.version,
  platform: process.platform,
  concurrency: CONCURRENCY_PER_WORKER,
  pollInterval: POLL_INTERVAL_MS,
  environment: process.env.NODE_ENV || 'development',
  sqsQueueUrl: process.env.SQS_QUEUE_URL
});

// ============================================================================
// TEACHER NUDGES
// ============================================================================

const TEACHER_NUDGES_FIRST_RUN_MS = 90 * 1000;
const TEACHER_NUDGES_DEFAULT_SWEEP_MINUTES = 5;

/**
 * TEACHER_NUDGES_SWEEP_MINUTES as milliseconds. Fractional minutes are allowed
 * (0.5 = every 30 s, for testing); anything below 0.1 minute, or not a number,
 * is refused rather than clamped, and the 5-minute default stands.
 */
function teacherNudgesSweepMs(raw = process.env.TEACHER_NUDGES_SWEEP_MINUTES) {
  const minutes = Number(raw);
  if (raw === undefined || raw === '' || !Number.isFinite(minutes) || minutes < 0.1) {
    return TEACHER_NUDGES_DEFAULT_SWEEP_MINUTES * 60 * 1000;
  }
  return Math.round(minutes * 60 * 1000);
}

/**
 * Arm the teacher-nudge sweep (see docs/features/teacher-nudges.md).
 *
 * GATED ON THE FLAG AT BOOT as well as inside runSweep: with
 * TEACHER_NUDGES_ENABLED off this registers nothing and arms nothing. Turning
 * the flag OFF takes effect on the very next tick (runSweep re-reads it);
 * turning it ON needs a restart. Several replicas each arming this is safe —
 * the sweep's claim is single-flight.
 *
 * First run 90 s after boot, then every TEACHER_NUDGES_SWEEP_MINUTES: a
 * deployment that restarts often resets the interval each time, so an interval
 * alone might never fire. Ticks are skipped while the worker shuts down.
 */
function armTeacherNudges() {
  const sweeper = require('../shared/services/nudges/teacher-nudges.sweeper');
  if (!sweeper.isEnabled()) {
    logToFile('Teacher-nudge sweep not enabled on this worker', { reason: 'TEACHER_NUDGES_ENABLED is off' });
    return false;
  }

  const { registerAllKinds } = require('../shared/services/nudges/kinds');
  const kinds = registerAllKinds(sweeper);
  const everyMs = teacherNudgesSweepMs();

  const runTeacherNudgesSweep = async () => {
    if (worker.isShuttingDown) return;
    try {
      await sweeper.runSweep({});
    } catch (error) {
      // runSweep never throws by contract; wrapped anyway, because an error
      // escaping here would surface as an unhandled rejection every tick.
      logToFile('Error in teacher-nudge sweep (non-fatal)', { error: error.message });
    }
  };

  setTimeout(() => {
    runTeacherNudgesSweep();
    setInterval(runTeacherNudgesSweep, everyMs);
  }, TEACHER_NUDGES_FIRST_RUN_MS);

  logToFile('Teacher-nudge sweep enabled', {
    kinds,
    firstRunSeconds: TEACHER_NUDGES_FIRST_RUN_MS / 1000,
    everyMinutes: everyMs / 60000,
  });
  return true;
}

// Recover stale requests before starting worker. Gated behind
// require.main === module so the file can be required as a library without
// firing the recovery sweep + worker start.
/**
 * @param {{inProcess?: boolean}} [opts] inProcess: running inside the bot
 *   (Baileys) -- the bot already serves /health, and a fatal worker error must
 *   not take the bot (and its WhatsApp session) down with it.
 */
function startWorker({ inProcess = false } = {}) {
  if (!inProcess) startHealthEndpoint();
  return Promise.all([
    // Teachers' own coaching reads depend on coaching_sessions.observation_type (own-coaching.js).
    require('../shared/services/coaching/own-coaching').probe(),
    recoverStaleLessonPlanRequests(),
    recoverStaleVideoRequests(),
    ExamGradingWorker.recoverStaleExamSessions(),
    // A coaching report whose job died with a previous worker (a deploy mid-report).
    require('../shared/services/coaching/stale-coaching-recovery').recoverStaleCoachingReports(),
  ]).then(() => {
    worker.start().catch((error) => {
      logToFile('❌ Fatal error in worker', {
        error: error.message,
        stack: error.stack,
      });
      if (!inProcess) process.exit(1);
    });

    // Periodic stale job recovery - runs every 5 minutes
    const STALE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
    setInterval(async () => {
      if (worker.isShuttingDown) return;
      try {
        await recoverStaleLessonPlanRequests();
        await recoverStaleVideoRequests();
        await ExamGradingWorker.recoverStaleExamSessions();
        await require('../shared/services/coaching/stale-coaching-recovery').recoverStaleCoachingReports();
      } catch (error) {
        logToFile('Error in periodic stale check', { error: error.message });
      }
    }, STALE_CHECK_INTERVAL_MS);

    logToFile('Periodic stale job recovery enabled (every 5 minutes)');

    // Debrief retry sweep: boot run (a redeploy resets the timer) + every 15
    // minutes. A no-op when /observe is unused (nothing matches the query).
    const runDebriefRetry = async () => {
      if (worker.isShuttingDown) return;
      try {
        await runDebriefRetrySweep();
      } catch (error) {
        logToFile('Error in debrief retry sweep (non-fatal)', { error: error.message });
      }
    };
    setTimeout(runDebriefRetry, 2 * 60 * 1000);
    setInterval(runDebriefRetry, DEBRIEF_RETRY_INTERVAL_MS);
    logToFile('Debrief retry sweep enabled (OBSERVE_DEBRIEF_RETRY_OFF=true disables)', { enabled: !debriefRetryOff() });

    // Scheduled teacher nudges — a no-op unless TEACHER_NUDGES_ENABLED is on.
    armTeacherNudges();
  });
}

if (require.main === module) {
  if (require('../shared/config/inline-worker').shouldRunWorkerInBot(process.env)) {
    // Linked WhatsApp (Baileys): the bot runs this worker in-process, because
    // only the bot can send on that session. A second consumer here would take
    // jobs and then fail to deliver them, so stand down.
    logToFile('CHANNEL_DRIVER=baileys: the bot runs the worker itself -- this standalone worker is not needed and is exiting. '
      + 'Set RUMI_INLINE_WORKER=off to run it separately.');
    process.exit(0);
  }
  installProcessHandlers();
  startWorker();
}

// Export for testing
module.exports = {
  SQSCoachingWorker, WORKER_ID, startWorker, installProcessHandlers, recoverStaleVideoRequests, runDebriefRetrySweep, worker,
  teacherNudgesSweepMs,
};
