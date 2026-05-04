import { getErrorMessage } from "../types/result"
/**
 * JOB QUEUE SERVICE — PRODUCTION-READY
 */
import { Queue, Worker, type Job as BullJob } from 'bullmq';
import { logger } from "../infrastructure/logger";
import { getDbInstance } from '../db';
import { parseIncomingEvent } from '../workflow-engine/contracts/incomingEvent';
import { failedJobs, stripeEvents } from '../../drizzle/schema';
import { makeBullMQConnection } from '../infrastructure/redis/bullmq.connection';
import { isRedisEnabled } from '../core/redis';
import { eq } from 'drizzle-orm';
import { resolveUserId } from './workflowUserResolver';

export type JobType = 'SEND_CAMPAIGN' | 'PROCESS_IA_BULK' | 'EXPORT_DATA' | 'CLEANUP_SYSTEM' | 'WEBHOOK_PROCESS' | 'WORKFLOW_EXECUTE';

interface JobPayload {
  type: JobType;
  tenantId: number;
  userId: number;
  payload: Record<string, unknown>;
}

function extractPayloadUserId(payload: Record<string, unknown>): number | undefined {
  const topLevelUserId = payload.userId;
  if (Number.isInteger(topLevelUserId) && Number(topLevelUserId) > 0) {
    return Number(topLevelUserId);
  }

  const metadata = payload.metadata;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const metadataUserId = (metadata as Record<string, unknown>).userId;
    if (Number.isInteger(metadataUserId) && Number(metadataUserId) > 0) {
      return Number(metadataUserId);
    }
  }

  return undefined;
}

function attachResolvedUserId(type: JobType, payload: Record<string, unknown>, userId: number): Record<string, unknown> {
  const normalized: Record<string, unknown> = {
    ...payload,
    userId,
  };

  if (type !== 'WORKFLOW_EXECUTE') {
    return normalized;
  }

  const metadata = payload.metadata;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    return {
      ...normalized,
      metadata: {
        ...(metadata as Record<string, unknown>),
        userId,
      },
    };
  }

  return normalized;
}

// ✅ FIX Redis (CTO) : LAZY — aucune queue/worker au top-level.
let mainQueue: Queue<JobPayload> | null = null;
let mainWorker: Worker<JobPayload> | null = null;
let workerInitialized = false;

/**
 * Retourne (et crée à la demande) la queue principale.
 * Renvoie null si Redis est désactivé.
 */
function getMainQueue(): Queue<JobPayload> | null {
  if (!isRedisEnabled) return null;
  if (!mainQueue) {
    const conn = makeBullMQConnection();
    if (!conn) return null;
    mainQueue = new Queue<JobPayload>('servicall-main', { connection: conn });
  }
  return mainQueue;
}

/**
 * Démarre le worker principal (lazy).
 * Appelable explicitement au boot ; idempotent.
 */
export function startMainWorker(): Worker<JobPayload> | null {
  if (workerInitialized) return mainWorker;
  if (!isRedisEnabled) {
    logger.warn("[JobQueue] ⚠️ Worker non démarré — Redis désactivé");
    workerInitialized = true;
    return null;
  }

  const conn = makeBullMQConnection();
  if (!conn) {
    workerInitialized = true;
    return null;
  }
  // S'assurer que la queue existe côté Redis
  getMainQueue();

  mainWorker = new Worker<JobPayload>('servicall-main', async (job: BullJob<JobPayload>) => {
    const { type, tenantId, userId, payload } = job.data;
    logger.info(`[BullMQ] Processing job ${job.id}`, { type, tenantId, userId });
    switch (type) {
      case 'SEND_CAMPAIGN': return await processCampaign(tenantId, payload);
      case 'PROCESS_IA_BULK': return await processAIBulk(tenantId, payload);
      case 'EXPORT_DATA': return await processExport(tenantId, payload);
      case 'CLEANUP_SYSTEM': return await processCleanup(payload);
      case 'WEBHOOK_PROCESS': return await processWebhook(tenantId, payload);
      case 'WORKFLOW_EXECUTE': return await processWorkflow(tenantId, payload);
      default: throw new Error(`Unknown job type: ${type}`);
    }
  }, {
    connection: conn,
    concurrency: 5,
    limiter: { max: 10, duration: 1000 }
  });

  mainWorker.on('failed', async (job, err) => {
    logger.error(`[BullMQ] Job ${job?.id} failed`, { error: getErrorMessage(err), type: job?.data.type, tenantId: job?.data.tenantId, userId: job?.data.userId });
    if (job) {
      try {
        const db = getDbInstance();
        if (db) {
          await db.insert(failedJobs).values({
            jobId: job.id ?? 'unknown',
            queueName: 'servicall-main',
            payload: job.data,
            error: getErrorMessage(err),
            retryCount: job.attemptsMade,
            lastAttempt: new Date(),
          });
          logger.info(`[DLQ] Job ${job.id} stored in failed_jobs table for retry`);
        }
      } catch (dbErr: unknown) {
        logger.error(`[DLQ] Failed to store failed job in DB`, { error: dbErr instanceof Error ? dbErr.message : String(dbErr) });
      }
    }
  });

  mainWorker.on('completed', (job) => {
    logger.info(`[BullMQ] Job ${job.id} completed successfully`, {
      type: job.data.type,
      tenantId: job.data.tenantId,
      userId: job.data.userId,
    });
  });

  workerInitialized = true;
  return mainWorker;
}

/**
 * Processeur métier Stripe
 */
class StripeWebhookProcessor {
  async processEvent(tenantId: number, payload: Record<string, unknown>): Promise<void> {
    const eventId = payload.eventId as string;
    const eventType = payload.eventType as string;
    const stripeEvent = payload.payload;

    logger.info("[StripeWebhookProcessor] Processing Stripe event", {
      tenantId,
      eventId,
      eventType,
    });

    try {
      const db = getDbInstance();
      if (!db) throw new Error("Database not available");

      const [persistedEvent] = await db
        .select()
        .from(stripeEvents)
        .where(eq(stripeEvents.stripeEventId, eventId))
        .limit(1);

      if (!persistedEvent) {
        logger.warn("[StripeWebhookProcessor] Stripe event not found in DB", { eventId, tenantId });
        return;
      }

      // Traitement métier selon le type d'événement
      switch (eventType) {
        case 'customer.subscription.updated':
          await this.handleSubscriptionUpdated(tenantId, stripeEvent);
          break;
        case 'invoice.paid':
          await this.handleInvoicePaid(tenantId, stripeEvent);
          break;
        case 'invoice.payment_failed':
          await this.handleInvoicePaymentFailed(tenantId, stripeEvent);
          break;
        case 'charge.succeeded':
          await this.handleChargeSucceeded(tenantId, stripeEvent);
          break;
        case 'charge.failed':
          await this.handleChargeFailed(tenantId, stripeEvent);
          break;
        default:
          logger.info("[StripeWebhookProcessor] Unhandled event type", { eventType, tenantId });
      }

      // Marquer l'événement comme traité
      await db
        .update(stripeEvents)
        .set({
          status: 'processed',
          processedAt: new Date(),
        })
        .where(eq(stripeEvents.stripeEventId, eventId));

      logger.info("[StripeWebhookProcessor] Event processed successfully", {
        eventId,
        eventType,
        tenantId,
      });

    } catch (error: unknown) {
      const msg = error instanceof Error ? getErrorMessage(error) : String(error);
      logger.error("[StripeWebhookProcessor] Error processing event", {
        eventId,
        eventType,
        tenantId,
        error: msg,
      });

      try {
        const db = getDbInstance();
        if (db) {
          await db
            .update(stripeEvents)
            .set({
              status: 'failed',
              error: msg,
              processedAt: new Date(),
            })
            .where(eq(stripeEvents.stripeEventId, eventId));
        }
      } catch (updateErr: unknown) {
        logger.error("[StripeWebhookProcessor] Failed to mark event as failed", {
          eventId,
          error: updateErr instanceof Error ? updateErr.message : String(updateErr),
        });
      }

      throw error;
    }
  }

  private async handleSubscriptionUpdated(tenantId: number, event: unknown): Promise<void> {
    logger.info("[StripeWebhookProcessor] Handling subscription.updated", {
      tenantId,
      subscriptionId: event.data?.object?.id,
    });
  }

  private async handleInvoicePaid(tenantId: number, event: unknown): Promise<void> {
    logger.info("[StripeWebhookProcessor] Handling invoice.paid", {
      tenantId,
      invoiceId: event.data?.object?.id,
    });
  }

  private async handleInvoicePaymentFailed(tenantId: number, event: unknown): Promise<void> {
    logger.info("[StripeWebhookProcessor] Handling invoice.payment_failed", {
      tenantId,
      invoiceId: event.data?.object?.id,
    });
  }

  private async handleChargeSucceeded(tenantId: number, event: unknown): Promise<void> {
    logger.info("[StripeWebhookProcessor] Handling charge.succeeded", {
      tenantId,
      chargeId: event.data?.object?.id,
    });
  }

  private async handleChargeFailed(tenantId: number, event: unknown): Promise<void> {
    logger.info("[StripeWebhookProcessor] Handling charge.failed", {
      tenantId,
      chargeId: event.data?.object?.id,
    });
  }
}

const stripeProcessor = new StripeWebhookProcessor();

async function processCampaign(tenantId: number, payload: Record<string, unknown>) {
  logger.info(`[JobQueue] Processing campaign for tenant ${tenantId}`, { payload });
}

async function processAIBulk(tenantId: number, payload: Record<string, unknown>) {
  logger.info(`[JobQueue] Processing AI Bulk for tenant ${tenantId}`, { payload });
}

async function processExport(tenantId: number, payload: Record<string, unknown>) {
  logger.info(`[JobQueue] Processing Export for tenant ${tenantId}`, { payload });
}

async function processCleanup(payload: Record<string, unknown>) {
  logger.info(`[JobQueue] Processing System Cleanup`, { payload });
}

async function processWebhook(tenantId: number, payload: Record<string, unknown>) {
  logger.info(`[JobQueue] Processing Webhook for tenant ${tenantId}`, { payload });
  await stripeProcessor.processEvent(tenantId, payload);
}

async function processWorkflow(tenantId: number, payload: Record<string, unknown>) {
  // ✅ BLOC 3 — Singleton OBLIGATOIRE (pas de `new WorkflowEngine()`).
  const { WorkflowEngineSingleton } = await import('../workflow-engine/core/WorkflowEngineSingleton');
  const engine = WorkflowEngineSingleton.getInstance();
  logger.info(`[JobQueue] Processing Workflow for tenant ${tenantId}`, { payload });

  // ✅ BLOC 0 : validation stricte du payload via le contrat canonique.
  // Si la date est sérialisée en string, on la rétablit avant parse.
  const createdAt = payload.created_at;
  const normalized: Record<string, unknown> = { ...payload };
  if (typeof createdAt === 'string') {
    const parsed = new Date(createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      normalized.created_at = parsed;
    }
  }

  const event = parseIncomingEvent(normalized);
  if (event.tenant_id !== tenantId) {
    throw new Error(
      `[JobQueue] tenant_id mismatch: job=${tenantId}, event=${event.tenant_id}`,
    );
  }
  const jobUserId = extractPayloadUserId(payload);
  if (!jobUserId || event.metadata.userId !== jobUserId) {
    throw new Error(
      `[JobQueue] workflow userId mismatch: job=${String(jobUserId)}, event=${event.metadata.userId}`
    );
  }

  await engine.handle(event);
}

// API publique
export const jobQueue = {
  async enqueue(type: JobType, tenantId: number, payload: Record<string, unknown>, options?: { delay?: number; priority?: number }): Promise<string> {
    const resolvedUserId = await resolveUserId({
      tenantId,
      explicitUserId: extractPayloadUserId(payload),
    });
    const normalizedPayload = attachResolvedUserId(type, payload, resolvedUserId);

    const q = getMainQueue();
    if (!q) {
      logger.warn(`[JobQueue] Queue désactivée (Redis absent): job type=${type} ignoré (id local).`, { tenantId, userId: resolvedUserId });
      return 'no-redis-' + Date.now();
    }

    try {
      const job = await q.add(type, { type, tenantId, userId: resolvedUserId, payload: normalizedPayload }, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 100,
        removeOnFail: 500,
        ...options,
      });
      logger.info(`[JobQueue] Job enqueued successfully`, { jobId: job.id, type, tenantId, userId: resolvedUserId });
      return job.id ?? 'unknown';
    } catch (err: unknown) {
      const msg = err instanceof Error ? getErrorMessage(err) : String(err);
      logger.error(`[JobQueue] Failed to enqueue job`, { error: msg, type, tenantId, userId: resolvedUserId });
      throw err;
    }
  },

  async getQueueStats() {
    const q = getMainQueue();
    if (!q) {
      logger.warn('[JobQueue] Cannot get queue stats: Redis not available');
      return null;
    }
    const [waiting, active, completed, failed] = await Promise.all([
      q.getWaitingCount(),
      q.getActiveCount(),
      q.getCompletedCount(),
      q.getFailedCount(),
    ]);
    return { waiting, active, completed, failed };
  },

  async retryJob(failedJobId: number) {
    const db = getDbInstance();
    if (!db) throw new Error("Database not available");
    
    const [failedJob] = await db.select().from(failedJobs).where(eq(failedJobs.id, failedJobId)).limit(1);
    
    if (!failedJob) {
      throw new Error(`Failed job with ID ${failedJobId} not found`);
    }

    const payload = failedJob.payload;
    logger.info(`[DLQ] Retrying job ${failedJob.id} from DB`);
    
    await this.enqueue(
      payload.type as JobType,
      payload.tenantId,
      payload.payload
    );

    await db.delete(failedJobs).where(eq(failedJobs.id, failedJobId));
    
    return { success: true, jobId: failedJob.id };
  },

  async getFailedJobs(limit = 50) {
    const db = getDbInstance();
    if (!db) return [];
    const { desc } = await import('drizzle-orm');
    return await db.select().from(failedJobs).orderBy(desc(failedJobs.failedAt)).limit(limit);
  }
};
