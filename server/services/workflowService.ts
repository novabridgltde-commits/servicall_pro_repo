/**
 * Workflow Service - Automation et règles métier
 * Module 7: Workflow Automation
 * ✅ BLOC 0 FIX: Création d'IncomingEvent UNIQUEMENT via createIncomingEvent
 * ✅ BLOC 1 FIX: Runtime canonique unique via WorkflowEngine
 * ✅ BLOC 1 FIX: CRUD workflows centralisé (Architecture Service)
 */

import { db, workflows, workflowExecutions } from "../db";
import { logger } from "../infrastructure/logger";
import { deleteCache, CACHE_KEYS } from "./cacheService";
// ✅ BLOC 3 — Utilisation OBLIGATOIRE du singleton.
// `new WorkflowEngine()` est interdit dans tout le code applicatif.
import { WorkflowEngineSingleton } from "../workflow-engine/core/WorkflowEngineSingleton";
import { Channel } from "../workflow-engine/types";
import { createIncomingEvent } from "../workflow-engine/contracts/incomingEvent";
import { normalizeEventType } from "../../shared/eventTypes";
import { eq, and, desc, count } from "drizzle-orm";
import { resolveUserId } from "./workflowUserResolver";

// ============================================
// WORKFLOW EXECUTION — CANONICAL RUNTIME
// ============================================

/**
 * Execute a workflow based on trigger.
 *
 * ⚠️ BLOC 1 : chaque exécution résout un userId valide.
 *  Si aucun userId explicite valide n'est fourni, un system user du tenant
 *  est utilisé. Aucun workflow ne part sans contexte utilisateur.
 */
export async function executeWorkflow(
  tenantId: number,
  trigger: string,
  context: Record<string, unknown>,
  userId?: number,
): Promise<void> {
  try {
    const resolvedUserId = await resolveUserId({ tenantId, explicitUserId: userId });

    // ✅ BLOC 2 — Normalisation STRICTE et CENTRALISÉE avant tout traitement.
    //   - throw AppError(INVALID_EVENT_TYPE) si trigger inconnu (pas de fallback).
    //   - garantit qu'un event non-canonique ne génère jamais un IncomingEvent.
    const canonicalTrigger = normalizeEventType(trigger);

    logger.info(`[Workflow Service] Triggering workflows for: ${canonicalTrigger}`, {
      tenantId,
      trigger,
      canonicalTrigger,
      userId: resolvedUserId,
    });

    const incomingEvent = createIncomingEvent({
      type: canonicalTrigger,
      channel: Channel.CALL,
      tenant_id: tenantId,
      source: "workflow_service",
      destination: "",
      data: context,
      metadata: {
        triggerType: canonicalTrigger,
        source: "workflow_service",
        userId: resolvedUserId,
      },
    });

    // ✅ BLOC 3 — Singleton global (cache et state stables, pas de recréation).
    const engine = WorkflowEngineSingleton.getInstance();
    const result = await engine.handle(incomingEvent);

    if (result.status === "no_workflow") {
      logger.info(`[Workflow Service] No active workflow found for trigger`, {
        tenantId,
        trigger,
        canonicalTrigger,
      });
    } else {
      logger.info(`[Workflow Service] Workflow executed successfully`, {
        tenantId,
        trigger,
        canonicalTrigger,
        result,
      });
    }

  } catch (error: unknown) {
    logger.error("[Workflow Service] Error in executeWorkflow", error, { tenantId, trigger });
    throw error;
  }
}

/**
 * Invalider le cache des workflows
 */
export async function invalidateWorkflowCache(tenantId: number): Promise<void> {
  await deleteCache(CACHE_KEYS.ACTIVE_WORKFLOWS(tenantId));
  logger.info("[Workflow Service] Workflow cache invalidated", { tenantId });
}

// ============================================
// WORKFLOW CRUD — SERVICE LAYER
// ============================================

export class WorkflowService {
  static async list(tenantId: number, limit: number = 50, offset: number = 0) {
    const [data, totalResult] = await Promise.all([
      db.select().from(workflows)
        .where(eq(workflows.tenantId, tenantId))
        .limit(limit)
        .offset(offset)
        .orderBy(desc(workflows.createdAt)),
      db.select({ value: count() })
        .from(workflows)
        .where(eq(workflows.tenantId, tenantId))
    ]);
    return { data, total: totalResult[0]?.value ?? 0 };
  }

  static async getById(id: number, tenantId: number) {
    const [workflow] = await db.select().from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.tenantId, tenantId)))
      .limit(1);
    return workflow || null;
  }

  static async create(data: {
    tenantId: number;
    name: string;
    description?: string | null;
    triggerType: string;
    triggerConfig?: unknown;
    actions: unknown[];
    isActive?: boolean;
  }) {
    // ✅ BUG #1 FIX CTO : colonnes réelles = trigger (NOT NULL) + steps.
    // triggerType et actions n'existent pas dans le schéma Drizzle.
    const normalizedTriggerConfig = WorkflowService._normalizeTriggerConfigForPersistence(
      data.triggerConfig,
      data.triggerType,
    );

    const [workflow] = await db.insert(workflows).values({
      tenantId: data.tenantId,
      name: data.name,
      description: data.description ?? null,
      trigger: data.triggerType,           // ✅ colonne réelle : trigger
      triggerConfig: normalizedTriggerConfig ?? null,
      steps: data.actions,                 // ✅ colonne réelle : steps
      isActive: data.isActive ?? true,
    }).returning();

    await invalidateWorkflowCache(data.tenantId);
    return workflow;
  }

  /**
   * ✅ BLOC 2 — Garantit qu'on ne stocke en DB QUE des events canoniques.
   * Si triggerConfig contient un eventType (mode "event"), il est normalisé.
   * Pour un trigger "manual"/"scheduled", on laisse passer.
   */
  static _normalizeTriggerConfigForPersistence(
    triggerConfig: unknown,
    triggerType: string,
  ): unknown {
    if (triggerType !== "event") {
      return triggerConfig ?? null;
    }
    if (!triggerConfig || typeof triggerConfig !== "object") {
      return triggerConfig ?? null;
    }
    const cfg = triggerConfig as Record<string, unknown>;
    const rawEvent = cfg["eventType"];
    if (typeof rawEvent !== "string" || rawEvent.length === 0) {
      return cfg;
    }
    // Throw si event inconnu — zero tolerance.
    const canonical = normalizeEventType(rawEvent);
    return { ...cfg, eventType: canonical };
  }

  static async update(id: number, tenantId: number, data: Partial<{
    name: string;
    description: string | null;
    triggerType: string;
    triggerConfig: unknown;
    actions: unknown[];
    isActive: boolean;
  }>) {
    // ✅ BUG #1 FIX CTO : mapper triggerType→trigger, actions→steps avant update.
    const patch = { ...data };
    if (patch.triggerType === "event" && patch.triggerConfig !== undefined) {
      patch.triggerConfig = WorkflowService._normalizeTriggerConfigForPersistence(
        patch.triggerConfig,
        "event",
      );
    }

    // Construire le set() avec les noms de colonnes réels
    const dbSet: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.name !== undefined) dbSet["name"] = patch.name;
    if (patch.description !== undefined) dbSet["description"] = patch.description;
    if (patch.triggerType !== undefined) dbSet["trigger"] = patch.triggerType;   // ✅ trigger
    if (patch.triggerConfig !== undefined) dbSet["triggerConfig"] = patch.triggerConfig;
    if (patch.actions !== undefined) dbSet["steps"] = patch.actions;             // ✅ steps
    if (patch.isActive !== undefined) dbSet["isActive"] = patch.isActive;

    const [updated] = await db.update(workflows)
      .set(dbSet)
      .where(and(eq(workflows.id, id), eq(workflows.tenantId, tenantId)))
      .returning();

    if (updated) {
      await invalidateWorkflowCache(tenantId);
    }
    return updated;
  }

  static async delete(id: number, tenantId: number) {
    const [deleted] = await db.delete(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.tenantId, tenantId)))
      .returning();

    if (deleted) {
      await invalidateWorkflowCache(tenantId);
    }
    return deleted;
  }

  static async getExecutionHistory(workflowId: number, limit: number = 50) {
    return await db.select()
      .from(workflowExecutions)
      .where(eq(workflowExecutions.workflowId, workflowId))
      .orderBy(desc(workflowExecutions.createdAt))
      .limit(limit);
  }
}

/**
 * Legacy exports for compatibility
 */
export const getWorkflowExecutionHistory = WorkflowService.getExecutionHistory;
export async function getTenantWorkflowExecutionHistory(tenantId: number, limit: number = 100) {
  return await db.select({
    execution: workflowExecutions,
    workflow: workflows,
  })
  .from(workflowExecutions)
  .innerJoin(workflows, eq(workflowExecutions.workflowId, workflows.id))
  .where(eq(workflows.tenantId, tenantId))
  .orderBy(desc(workflowExecutions.createdAt))
  .limit(limit);
}

/**
 * Helper : déclenche le workflow "call.completed" (canon BLOC 2) pour un appel terminé.
 * Si aucun userId explicite valide n'est fourni, le service résout le
 * system user du tenant avant exécution.
 */
export async function triggerCallCompletedWorkflow(params: {
  tenantId: number;
  callId: number;
  userId?: number;
  outcome?: string;
}): Promise<void> {
  await executeWorkflow(
    params.tenantId,
    "call.completed",
    { callId: params.callId, outcome: params.outcome },
    params.userId,
  );
}
