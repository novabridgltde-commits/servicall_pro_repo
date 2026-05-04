import { getErrorMessage } from "../types/result"
import type { ConnectionOptions, QueueOptions, QueueEventsOptions, WorkerOptions } from "bullmq";

/**
 * Advanced BullMQ Service
 * ✅ FIX Redis (CTO) : Lazy factories, fallback gracieux si Redis absent.
 */

import { Queue, Worker, QueueEvents } from "bullmq";
import { logger } from "../infrastructure/logger";
import { makeBullMQConnection } from "../infrastructure/redis/bullmq.connection";
import { isRedisEnabled } from "../core/redis";

export interface SMSQueueData {
  phoneNumber: string;
  content: string;
  tenantId: number;
  prospectId?: number;
  campaignId?: number;
  priority?: number;
}

export interface AIGenerationQueueData {
  prompt: string;
  tenantId: number;
  userId: number;
  type: "social_post" | "email" | "sms" | "call_script";
  priority?: number;
}

export interface WorkflowQueueData {
  workflowId: number;
  tenantId: number;
  prospectId: number;
  actionType: string;
  payload?: Record<string, unknown>;
  priority?: number;
}

/**
 * Construit la config BullMQ à la demande (lazy).
 * Retourne null si Redis désactivé → les queues sont désactivées.
 */
function buildQueueConfig() {
  const connection = makeBullMQConnection();
  if (!connection) return null;
  return {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential" as const, delay: 2000 },
      removeOnComplete: true,
      removeOnFail: false,
    },
  };
}

/**
 * Service de gestion des queues BullMQ avancées
 */
export class AdvancedBullMQService {
  private smsQueue: Queue<SMSQueueData> | null = null;
  private aiQueue: Queue<AIGenerationQueueData> | null = null;
  private workflowQueue: Queue<WorkflowQueueData> | null = null;

  private smsWorker: Worker<SMSQueueData> | null = null;
  private aiWorker: Worker<AIGenerationQueueData> | null = null;
  private workflowWorker: Worker<WorkflowQueueData> | null = null;

  private initialized = false;
  private listenersSetup = false;

  constructor() {
    // ✅ LAZY : aucun side-effect ici. ensureQueues() au premier usage.
    if (!isRedisEnabled) {
      logger.warn("[BullMQ] Redis désactivé — queues advanced désactivées");
    }
  }

  /**
   * Initialise les queues à la demande.
   * @returns true si les queues sont disponibles, false sinon.
   */
  private ensureQueues(): boolean {
    if (this.initialized) {
      return this.smsQueue !== null;
    }
    this.initialized = true;

    const cfg = buildQueueConfig();
    if (!cfg) return false;

    try {
      this.smsQueue = new Queue<SMSQueueData>("sms-queue", cfg as QueueOptions);
      this.aiQueue = new Queue<AIGenerationQueueData>("ai-generation-queue", cfg as QueueOptions);
      this.workflowQueue = new Queue<WorkflowQueueData>("workflow-queue", cfg as QueueOptions);
      this.setupEventListeners();
      return true;
    } catch (err) {
      logger.warn("[BullMQ] Impossible d'initialiser les queues advanced", {
        error: err instanceof Error ? err.message : String(err),
      });
      this.smsQueue = this.aiQueue = this.workflowQueue = null;
      return false;
    }
  }

  /**
   * Configure les event listeners pour les queues
   */
  private setupEventListeners(): void {
    if (this.listenersSetup) return;
    const cfg = buildQueueConfig();
    if (!cfg) return;

    const queues = [
      { queue: this.smsQueue, name: "SMS" },
      { queue: this.aiQueue, name: "AI" },
      { queue: this.workflowQueue, name: "Workflow" },
    ];

    queues.forEach(({ queue, name }) => {
      if (!queue) return;
      const events = new QueueEvents(queue.name, cfg as QueueEventsOptions);

      events.on("completed", ({ jobId }) => {
        logger.debug(`[BullMQ] ${name} job completed`, { jobId });
      });

      events.on("failed", ({ jobId, failedReason }) => {
        logger.error(`[BullMQ] ${name} job failed`, { jobId, reason: failedReason });
      });

      events.on("stalled", ({ jobId }) => {
        logger.warn(`[BullMQ] ${name} job stalled`, { jobId });
      });
    });

    this.listenersSetup = true;
  }

  /**
   * Ajoute un job d'envoi SMS à la queue
   */
  async enqueueSMS(data: SMSQueueData): Promise<string> {
    if (!this.ensureQueues() || !this.smsQueue) {
      logger.warn("[BullMQ] enqueueSMS ignoré — Redis indisponible");
      return "";
    }
    try {
      const job = await this.smsQueue.add("send-sms", data, {
        priority: data.priority ?? 5,
        jobId: `sms-${data.tenantId}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      });
      logger.info("[BullMQ] SMS job enqueued", { jobId: job.id, phoneNumber: data.phoneNumber });
      return job.id as string;
    } catch (error: unknown) {
      logger.error("[BullMQ] Error enqueueing SMS", { error: error instanceof Error ? getErrorMessage(error) : String(error) });
      throw error;
    }
  }

  /**
   * Ajoute un job de génération IA à la queue
   */
  async enqueueAIGeneration(data: AIGenerationQueueData): Promise<string> {
    if (!this.ensureQueues() || !this.aiQueue) {
      logger.warn("[BullMQ] enqueueAIGeneration ignoré — Redis indisponible");
      return "";
    }
    try {
      const job = await this.aiQueue.add("generate-ai", data, {
        priority: data.priority ?? 3,
        jobId: `ai-${data.tenantId}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      });
      logger.info("[BullMQ] AI generation job enqueued", { jobId: job.id, type: data.type });
      return job.id as string;
    } catch (error: unknown) {
      logger.error("[BullMQ] Error enqueueing AI generation", { error: error instanceof Error ? getErrorMessage(error) : String(error) });
      throw error;
    }
  }

  /**
   * Ajoute un job de workflow à la queue
   */
  async enqueueWorkflow(data: WorkflowQueueData): Promise<string> {
    if (!this.ensureQueues() || !this.workflowQueue) {
      logger.warn("[BullMQ] enqueueWorkflow ignoré — Redis indisponible");
      return "";
    }
    try {
      const job = await this.workflowQueue.add("execute-workflow", data, {
        priority: data.priority ?? 5,
        jobId: `workflow-${data.tenantId}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      });
      logger.info("[BullMQ] Workflow job enqueued", { jobId: job.id, workflowId: data.workflowId });
      return job.id as string;
    } catch (error: unknown) {
      logger.error("[BullMQ] Error enqueueing workflow", { error: error instanceof Error ? getErrorMessage(error) : String(error) });
      throw error;
    }
  }

  /**
   * Démarre les workers
   */
  async startWorkers(): Promise<void> {
    const cfg = buildQueueConfig();
    if (!cfg) {
      logger.warn("[BullMQ] startWorkers ignoré — Redis indisponible");
      return;
    }
    this.ensureQueues();
    try {
      this.smsWorker = new Worker<SMSQueueData>(
        "sms-queue",
        async (job: unknown) => {
          logger.info("[BullMQ] Processing SMS job", { jobId: (job as any).id });
          await new Promise<void>((resolve) => setTimeout(resolve, 1000));
          return { success: true, jobId: (job as any).id };
        },
        cfg as WorkerOptions
      );

      this.aiWorker = new Worker<AIGenerationQueueData>(
        "ai-generation-queue",
        async (job: unknown) => {
          logger.info("[BullMQ] Processing AI generation job", { jobId: (job as any).id });
          await new Promise<void>((resolve) => setTimeout(resolve, 2000));
          return { success: true, jobId: (job as any).id };
        },
        cfg as WorkerOptions
      );

      this.workflowWorker = new Worker<WorkflowQueueData>(
        "workflow-queue",
        async (job: unknown) => {
          logger.info("[BullMQ] Processing workflow job", { jobId: (job as any).id });
          await new Promise<void>((resolve) => setTimeout(resolve, 1500));
          return { success: true, jobId: (job as any).id };
        },
        cfg as WorkerOptions
      );

      logger.info("[BullMQ] All workers started");
    } catch (error: unknown) {
      logger.error("[BullMQ] Error starting workers", { error: error instanceof Error ? getErrorMessage(error) : String(error) });
      throw error;
    }
  }

  /**
   * Arrête les workers
   */
  async stopWorkers(): Promise<void> {
    try {
      if (this.smsWorker) await this.smsWorker.close();
      if (this.aiWorker) await this.aiWorker.close();
      if (this.workflowWorker) await this.workflowWorker.close();
      logger.info("[BullMQ] All workers stopped");
    } catch (error: unknown) {
      logger.error("[BullMQ] Error stopping workers", { error: error instanceof Error ? getErrorMessage(error) : String(error) });
    }
  }

  /**
   * Récupère les statistiques des queues
   */
  async getStats(): Promise<unknown> {
    if (!this.ensureQueues() || !this.smsQueue || !this.aiQueue || !this.workflowQueue) {
      return { sms: null, ai: null, workflow: null, redis: "disabled" };
    }
    try {
      const smsStats = await this.smsQueue.getJobCounts();
      const aiStats = await this.aiQueue.getJobCounts();
      const workflowStats = await this.workflowQueue.getJobCounts();

      return {
        sms: smsStats,
        ai: aiStats,
        workflow: workflowStats,
        timestamp: new Date().toISOString(),
      };
    } catch (error: unknown) {
      logger.error("[BullMQ] Error getting stats", { error: error instanceof Error ? getErrorMessage(error) : String(error) });
      return null;
    }
  }

  /**
   * Vide une queue
   */
  async flushQueue(queueName: "sms" | "ai" | "workflow"): Promise<void> {
    if (!this.ensureQueues()) return;
    try {
      const queue =
        queueName === "sms"
          ? this.smsQueue
          : queueName === "ai"
            ? this.aiQueue
            : this.workflowQueue;
      if (!queue) return;
      await queue.clean(0, 1000);
      logger.info(`[BullMQ] Queue ${queueName} flushed`);
    } catch (error: unknown) {
      logger.error(`[BullMQ] Error flushing queue ${queueName}`, { error: error instanceof Error ? getErrorMessage(error) : String(error) });
    }
  }
}

// ✅ LAZY : instance créée à la demande (pas de side-effect au top-level).
let _advancedBullMQService: AdvancedBullMQService | null = null;
export function getAdvancedBullMQService(): AdvancedBullMQService {
  if (!_advancedBullMQService) {
    _advancedBullMQService = new AdvancedBullMQService();
  }
  return _advancedBullMQService;
}

/**
 * @deprecated Utiliser getAdvancedBullMQService() pour éviter le side-effect d'import.
 * Conservé pour compat — la construction reste safe (lazy en interne).
 */
export const advancedBullMQService = new Proxy({} as AdvancedBullMQService, {
  get(_t, prop) {
    const svc = getAdvancedBullMQService() as any;
    const v = svc[prop];
    return typeof v === "function" ? v.bind(svc) : v;
  },
});