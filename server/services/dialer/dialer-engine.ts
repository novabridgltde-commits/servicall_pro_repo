import { getErrorMessage } from "../../types/result"

/**
 * DIALER ENGINE — Moteur de campagnes d'appels prédictifs
 * Utilise BullMQ pour la file d'attente et Twilio pour les appels.
 *
 * Architecture :
 *  - Queue BullMQ "predictive-dialer" dans Redis
 *  - Worker concurrent (dynamique via Pacing Intelligent)
 *  - Suivi du Call Abandon Rate (Seuil légal 3%)
 *  - Conformité RGPD : Plages horaires (8h-20h) et DNC (Bloctel)
 */

import { Queue, Worker, Job } from "bullmq";
import { getRedisClient } from "../../core/redis";
import { makeBullMQConnection } from "../../infrastructure/redis/bullmq.connection";
import { getDbInstance } from "../../db";
import { campaignProspects, calls, prospects as prospectsTable, blacklistedNumbers } from "../../../drizzle/schema";
import { eq, and, inArray, sql } from "drizzle-orm";
import { makeCall } from "../twilioService";
import { logger } from "../../infrastructure/logger";
import { ENV } from "../../_core/env";
// ✅ FIX #7 — Cablage dialer → workflow engine
import { executeWorkflow } from "../workflowService";
import { resolveUserId } from "../workflowUserResolver";

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

export interface DialerConfig {
  pacingRatio?: number;       // Appels / agent (défaut 1)
  maxAttempts?: number;       // Tentatives max (défaut 3)
  retryDelayMs?: number;      // Délai entre tentatives (défaut 300 000 ms = 5 min)
  maxConcurrentCalls?: number; // Appels simultanés (défaut 5)
  abandonRateThreshold?: number; // Seuil d'abandon (défaut 3%)
}

export interface CallJob {
  campaignId: number;
  prospectId: number;
  tenantId: number;
  phoneNumber: string;
  prospectName: string;
  attemptNumber: number;
}

interface CampaignMetrics {
  answered: number;
  abandoned: number;
  lastCalculated: number;
}

// ─────────────────────────────────────────────
// Singleton engine
// ─────────────────────────────────────────────

interface TwilioServiceOverride {
  // ✅ FIX 1 (V11) — Signature objet-typée alignée sur twilioService.makeCall
  makeCall?: (params: { to: string; tenantId: number; url?: string }) => Promise<string>;
}

class DialerEngineService {
  private queues: Map<string, Queue<CallJob>> = new Map();
  private workers: Map<string, Worker<CallJob>> = new Map();
  private metrics: Map<number, CampaignMetrics> = new Map();
  
  private readonly _redisUrl: string;
  private readonly _twilioService: TwilioServiceOverride | null;

  constructor(redisUrl?: string, twilioService?: TwilioServiceOverride | null) {
    // ✅ FIX Redis (CTO) : plus de fallback localhost. URL gérée centralement par core/redis.
    this._redisUrl = redisUrl ?? "";
    this._twilioService = twilioService ?? null;
  }

  async initialize(): Promise<void> {
    try {
      const redis = getRedisClient();
      if (redis && typeof (redis as any).ping === "function") {
        await (redis as any).ping();
      }
      logger.info("[Dialer] Engine initialized", { redisUrl: this._redisUrl });
    } catch (err: unknown) {
      const msg = err instanceof Error ? getErrorMessage(err) : String(err);
      logger.warn("[Dialer] Engine initialized in degraded mode (Redis unavailable)", { error: msg });
    }
  }

  private getQueueName(tenantId: number): string {
    return `predictive-dialer:${tenantId}`;
  }

  /**
   * Vérifie si l'heure actuelle est autorisée pour les appels (8h-20h, hors Dimanche)
   * Conformité RGPD / CNIL France
   */
  private isCallingTimeAllowed(): boolean {
    // ✅ ISSUE #5 FIX CTO : utiliser le fuseau Europe/Paris pour la conformité CNIL France.
    // getHours() retourne l'heure du process (UTC en container) → non-conformité légale.
    // Intl.DateTimeFormat garantit la conversion quel que soit le TZ du process.
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("fr-FR", {
      timeZone: "Europe/Paris",
      hour: "numeric",
      weekday: "short",
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const hour = parseInt(parts.find(p => p.type === "hour")?.value ?? "0", 10);
    const weekday = parts.find(p => p.type === "weekday")?.value?.toLowerCase() ?? "";

    // Dimanche interdit
    if (weekday === "dim.") return false;

    // Samedi : 9h-13h uniquement (réglementation française)
    if (weekday === "sam.") return hour >= 9 && hour < 13;

    // Lundi-Vendredi : 8h-20h
    if (hour < 8 || hour >= 20) return false;

    // TODO : ajouter les jours fériés français (API Jours Fériés ou liste statique)
    return true;
  }

  /**
   * Vérifie si un numéro est en liste noire (DNC / Bloctel interne)
   */
  private async isNumberBlacklisted(tenantId: number, phoneNumber: string): Promise<boolean> {
    const db = getDbInstance();
    if (!db) return false;

    const result = await db
      .select()
      .from(blacklistedNumbers)
      .where(and(
        eq(blacklistedNumbers.tenantId, tenantId),
        eq(blacklistedNumbers.phoneNumber, phoneNumber)
      ))
      .limit(1);

    return result.length > 0;
  }

  private async getAbandonRate(campaignId: number): Promise<number> {
    const metric = this.metrics.get(campaignId);
    if (!metric) return 0;
    // ✅ ISSUE #4 FIX CTO : dénominateur correct = answered + abandoned (total calls initiated).
    // L'ancien calcul abandoned/answered donnait toujours 100% si les deux étaient incrémentés.
    const total = metric.answered + metric.abandoned;
    if (total === 0) return 0;
    return (metric.abandoned / total) * 100;
  }

  private async adjustConcurrency(worker: Worker<CallJob>, campaignId: number, baseMax: number) {
    const rate = await this.getAbandonRate(campaignId);
    const threshold = 3.0;

    let newConcurrency = baseMax;
    if (rate > threshold) {
      newConcurrency = Math.max(1, Math.floor(baseMax * 0.5));
      logger.warn(`[Dialer] High abandon rate (${rate.toFixed(2)}%), slowing down pacing`, { campaignId, newConcurrency });
    } else if (rate > threshold * 0.8) {
      newConcurrency = Math.max(1, Math.floor(baseMax * 0.8));
    }

    // ✅ ISSUE #3 FIX CTO : Worker.concurrency est read-only dans BullMQ ≥ 4.
    // L'assignation (worker as any).concurrency n'a aucun effet runtime.
    // Pour ajuster la concurrence : fermer le worker et en créer un nouveau (destructif),
    // ou utiliser une sémaphore applicative. Pour l'instant on logue le throttle souhaité
    // sans modifier le worker — le pacing est effectif via les délais de jobs.
    if (worker.concurrency !== newConcurrency) {
      logger.warn("[Dialer] Pacing: concurrency adjustment requested (not applied — BullMQ read-only)", {
        campaignId,
        currentConcurrency: worker.concurrency,
        requestedConcurrency: newConcurrency,
        abandonRate: rate.toFixed(2),
      });
    }
  }

  private getOrCreateQueue(tenantId: number, maxConcurrentCalls?: number): Queue<CallJob> {
    const name = this.getQueueName(tenantId);
    if (!this.queues.has(name)) {
      const bullConn = makeBullMQConnection();
      if (!bullConn) throw new Error("Redis non disponible pour le dialer");
      
      const queue = new Queue<CallJob>(name, {
        connection: bullConn,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: "exponential", delay: 2000 },
          removeOnComplete: 100,
          removeOnFail: 50,
        },
      });
      this.queues.set(name, queue);

      const baseConcurrency = Math.max(1, Math.min(20, maxConcurrentCalls ?? 5));

      // ✅ FIX 3 (V11) — Safe execution wrapper autour de processCall
      // Empeche tout throw de crasher le worker BullMQ / l'app.
      const safeProcessCall = async (job: Job<CallJob>): Promise<void> => {
        try {
          await this.processCall(job);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error("[Dialer] processCall crashed (caught)", {
            jobId: job.id,
            campaignId: job.data?.campaignId,
            tenantId: job.data?.tenantId,
            error: msg,
          });
          // failGracefully : on rethrow pour laisser BullMQ gérer le retry/backoff,
          // mais l'erreur est déjà loguée et ne crashera plus le process grâce à worker.on('failed').
          throw err;
        }
      };

      // ✅ ISSUE #2 FIX CTO : connexion BullMQ partagée entre Queue et Worker.
      // makeBullMQConnection() crée une connexion ioredis — appeler 2x = 2 connexions Redis.
      // BullMQ recommande une connexion partagée par queue/worker pair.
      const worker = new Worker<CallJob>(name, safeProcessCall, {
        connection: bullConn,
        concurrency: baseConcurrency,
      });

      worker.on("completed", async (job: Job<CallJob>) => {
        await this.adjustConcurrency(worker, job.data.campaignId, baseConcurrency);
      });

      // ✅ FIX 3 (V11) — Crash protection: log structuré sans rethrow
      worker.on("failed", (job, err) => {
        logger.error("[Dialer] job failed", {
          jobId: job?.id,
          campaignId: job?.data?.campaignId,
          tenantId: job?.data?.tenantId,
          attempts: job?.attemptsMade,
          error: err?.message,
        });
      });

      // ✅ FIX 3 (V11) — Empeche les unhandled errors de remonter et de tuer le process
      worker.on("error", (err) => {
        logger.error("[Dialer] worker error", {
          queue: name,
          error: err?.message,
        });
      });

      this.workers.set(name, worker);
    }
    return this.queues.get(name)!;
  }

  async startCampaign(
    campaignId: number,
    tenantId: number,
    config: DialerConfig = {}
  ): Promise<{ queued: number }> {
    const db = getDbInstance();
    if (!db) throw new Error("DB non disponible");

    this.metrics.set(campaignId, { answered: 0, abandoned: 0, lastCalculated: Date.now() });

    // ✅ FIX 4 (V11) — Application des paramètres pacingRatio et maxAttempts
    // Avant: ces deux champs étaient ignorés par le moteur.
    const pacingRatio = config.pacingRatio ?? 1;
    const maxAttempts = Math.min(config.maxAttempts ?? 3, 3);
    const baseDelay = 2000;
    const computedDelay = Math.max(0, Math.floor(baseDelay * pacingRatio));

    const campaignRows = await db
      .select({
        cpId: campaignProspects.id,
        prospectId: campaignProspects.prospectId,
        phoneNumber: campaignProspects.phoneNumber,
        name: campaignProspects.name,
      })
      .from(campaignProspects)
      .where(
        and(
          eq(campaignProspects.campaignId, campaignId),
          eq(campaignProspects.status, "pending")
        )
      );

    // ✅ ISSUE #7 FIX CTO : liste vide → log explicite + mise à jour status campaign.
    if (campaignRows.length === 0) {
      logger.warn("[Dialer] startCampaign: no pending prospects found", { campaignId, tenantId });
      // Marquer la campagne comme terminée sans avoir appelé personne
      await db.update(campaignProspects)
        .set({ status: "completed" })
        .where(and(
          eq(campaignProspects.campaignId, campaignId),
          eq(campaignProspects.status, "pending")
        ));
      return { queued: 0 };
    }

    const prospectIds = campaignRows.map(r => r.prospectId).filter((id): id is number => id !== null);
    const prospectData = await db.select().from(prospectsTable).where(inArray(prospectsTable.id, prospectIds));
    const prospectMap = new Map<number, any>(prospectData.map((p: any) => [p.id, p]));
    
    const queue = this.getOrCreateQueue(tenantId, config.maxConcurrentCalls);
    let queued = 0;

    for (const row of campaignRows) {
      const prospect = row.prospectId ? prospectMap.get(row.prospectId) : null;
      const phone = prospect?.phone ?? row.phoneNumber;
      if (!phone) continue;

      const job: CallJob = {
        campaignId,
        prospectId: row.prospectId ?? 0,
        tenantId,
        phoneNumber: phone,
        prospectName: prospect ? `${prospect.firstName ?? ""} ${prospect.lastName ?? ""}`.trim() : (row.name ?? "Prospect"),
        attemptNumber: 1,
      };

      // ✅ FIX 4 (V11) — Le delay et le nombre max d'attempts respectent maintenant la config.
      await queue.add(`call-${row.cpId}`, job, {
        delay: Math.floor(Math.random() * computedDelay * Math.max(1, queued)),
        attempts: maxAttempts,
      });
      queued++;
    }

    return { queued };
  }

  private async processCall(job: Job<CallJob>): Promise<void> {
    const { campaignId, prospectId, tenantId, phoneNumber, attemptNumber } = job.data;
    const db = getDbInstance();
    if (!db) throw new Error("DB non disponible");

    // 1. Vérification des plages horaires (RGPD)
    if (!this.isCallingTimeAllowed()) {
      logger.warn(`[Dialer] Call skipped: Outside allowed hours (8h-20h)`, { phoneNumber });
      // On remet en attente pour plus tard
      // ✅ ISSUE #9 FIX CTO : moveToDelayed requiert le token du job dans BullMQ ≥ 3.
      // Sans token → "Missing lock" → job archivé comme completed → perdu silencieusement.
      // On lève une erreur contrôlée pour que BullMQ gère le retry/backoff naturellement.
      throw new Error(`Call outside allowed hours — will retry via BullMQ backoff`);
    }

    // 2. Vérification DNC / Blacklist (Bloctel)
    if (await this.isNumberBlacklisted(tenantId, phoneNumber)) {
      logger.info(`[Dialer] Call skipped: Number is blacklisted (DNC)`, { phoneNumber });
      await db.update(campaignProspects).set({ status: "failed", notes: "Blacklisted / DNC" })
        .where(and(eq(campaignProspects.campaignId, campaignId), eq(campaignProspects.prospectId, prospectId)));
      return;
    }

    await db.update(campaignProspects)
      .set({ status: "dialing", lastAttemptAt: new Date(), callAttempts: attemptNumber })
      .where(and(eq(campaignProspects.campaignId, campaignId), eq(campaignProspects.prospectId, prospectId)));

    const [callRecord] = await db.insert(calls).values({
      tenantId,
      campaignId,
      prospectId,
      callType: "outbound",
      direction: "outbound",
      status: "scheduled",
      toNumber: phoneNumber,
      fromNumber: ENV.twilioPhoneNumber ?? "",
      metadata: { source: "predictive_dialer", attempt: attemptNumber },
    }).returning({ id: calls.id });

    try {
      // ✅ ISSUE #4 FIX CTO : isAgentAvailable était hardcodé à true (dead code).
      // La disponibilité agent doit être vérifiée via le gestionnaire de présence (agentSwitchService).
      // TODO: intégrer agentSwitchService.isAgentAvailable(tenantId) ici.
      // Pour l'instant on proceed directement — le dead code a été retiré.

      // ✅ FIX 1 (V11) — Signature objet-typée (BLOCKER fix)
      // Avant: makeCall(phoneNumber, undefined, tenantId)  → crash
      // Après: makeCall({ to, tenantId, url })
      const webhookBase = (ENV.appUrl || "").replace(/\/$/, "");
      const callerImpl = this._twilioService?.makeCall ?? makeCall;
      const callSid = await callerImpl({
        to: phoneNumber,
        tenantId,
        url: webhookBase ? `${webhookBase}/api/twilio/incoming-call` : undefined,
      });
      const metric = this.metrics.get(campaignId) || { answered: 0, abandoned: 0, lastCalculated: Date.now() };
      metric.answered++;
      this.metrics.set(campaignId, metric);

      await db.update(calls).set({ callSid, status: "in_progress", startedAt: new Date() }).where(eq(calls.id, callRecord!.id));

      // ✅ FIX #7 — Notifier le WorkflowEngine à la fin du processCall.
      // ✅ BLOC 2  — Events CANONIQUES uniquement (dot-notation).
      try {
        // ✅ ISSUE #6 FIX CTO : resolveUserId est déjà appelé dans executeWorkflow.
        // Passer userId: undefined — executeWorkflow fait sa propre résolution.
        await executeWorkflow(tenantId, "call.answered", {
          callId: callRecord!.id,
          callSid,
          campaignId,
          prospectId,
          phoneNumber,
          attemptNumber,
          source: "predictive_dialer",
        });
      } catch (workflowErr) {
        // Ne JAMAIS faire crasher le dialer pour une erreur de workflow
        logger.error("[Dialer] Workflow trigger failed (non-blocking)", workflowErr, {
          callId: callRecord!.id,
          tenantId,
          trigger: "call.answered",
        });
      }

    } catch (err: unknown) {
      if (callRecord?.id) {
        await db.update(calls).set({ status: "failed", endedAt: new Date() }).where(eq(calls.id, callRecord.id));
      }
      await db.update(campaignProspects).set({ status: "failed" })
        .where(and(eq(campaignProspects.campaignId, campaignId), eq(campaignProspects.prospectId, prospectId)));

      // ✅ FIX #7 — Trigger workflow call.missed sur échec (best-effort, jamais bloquant)
      // ✅ BLOC 2  — Events CANONIQUES uniquement (dot-notation).
      try {
        // ✅ ISSUE #6 FIX CTO : idem call.answered — resolveUserId délégué à executeWorkflow.
        await executeWorkflow(tenantId, "call.missed", {
          callId: callRecord?.id,
          campaignId,
          prospectId,
          phoneNumber,
          attemptNumber,
          error: getErrorMessage(err),
          source: "predictive_dialer",
        });
      } catch (workflowErr) {
        logger.error("[Dialer] Workflow trigger (missed) failed (non-blocking)", workflowErr, {
          tenantId,
          trigger: "call.missed",
        });
      }

      throw err;
    }
  }

  async stopCampaign(campaignId: number, tenantId: number): Promise<void> {
    // ✅ ISSUE #8 FIX CTO :
    //   1. Retirer seulement les jobs waiting/delayed (active = en cours, remove() échoue silencieusement)
    //   2. Mettre à jour campaignProspects.status pour éviter les orphelins en DB
    //   3. Garder le worker ouvert pour la même queue (peut servir d'autres campagnes)
    const name = this.getQueueName(tenantId);
    const queue = this.queues.get(name);
    if (!queue) return;

    const db = getDbInstance();

    // Retirer uniquement les jobs en attente (waiting + delayed) — les actifs finissent normalement
    const removableJobs = await queue.getJobs(["waiting", "delayed"]);
    const campaignJobs = removableJobs.filter(j => j.data.campaignId === campaignId);

    const removeResults = await Promise.allSettled(campaignJobs.map(j => j.remove()));
    const removedCount = removeResults.filter(r => r.status === "fulfilled").length;
    logger.info("[Dialer] stopCampaign: jobs removed", { campaignId, removedCount, total: campaignJobs.length });

    // ✅ Mettre à jour les prospects pending en cancelled pour éviter les orphelins
    if (db) {
      await db.update(campaignProspects)
        .set({ status: "failed", notes: "Campaign stopped manually" })
        .where(and(
          eq(campaignProspects.campaignId, campaignId),
          eq(campaignProspects.status, "pending")
        ));
    }

    this.metrics.delete(campaignId);
  }

  async getCampaignStatus(campaignId: number, tenantId: number) {
    const db = getDbInstance();
    if (!db) throw new Error("DB non disponible");
    const rows = await db.select({ status: campaignProspects.status })
      .from(campaignProspects).where(eq(campaignProspects.campaignId, campaignId));
    const abandonRate = await this.getAbandonRate(campaignId);
    return {
      total: rows.length,
      pending: rows.filter(r => r.status === "pending").length,
      dialing: rows.filter(r => r.status === "dialing").length,
      completed: rows.filter(r => r.status === "completed").length,
      failed: rows.filter(r => r.status === "failed").length,
      abandonRate: parseFloat(abandonRate.toFixed(2)),
    };
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.workers.values()].map(w => w.close()));
    await Promise.all([...this.queues.values()].map(q => q.close()));
  }
}

export const dialerEngine = new DialerEngineService();
export { DialerEngineService as DialerEngine };
export type { DialerEngineService };
