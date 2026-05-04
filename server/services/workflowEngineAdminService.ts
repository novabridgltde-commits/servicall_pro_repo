import { getErrorMessage } from "../types/result"
/**
 * WORKFLOW ENGINE ADMIN SERVICE — SERVICALL V8
 * ─────────────────────────────────────────────────────────────
 * Service pour la gestion administrative du moteur de workflow.
 * Gère les dead letters, les retries et les opérations de maintenance.
 *
 * ✅ BLOC 0 FIX :
 *   - Réhydratation des dead letters via parseIncomingEvent
 *     (validation Zod stricte — aucun cast `as Record<string, unknown>`)
 */

import { db, workflowDeadLetters } from "../db";
import { eq, and, desc } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { logger } from "../infrastructure/logger";
// ✅ BLOC 3 — Utilisation OBLIGATOIRE du singleton (pas de `new WorkflowEngine()`).
import { WorkflowEngineSingleton } from "../workflow-engine/core/WorkflowEngineSingleton";
import { parseIncomingEvent } from "../workflow-engine/contracts/incomingEvent";

// ✅ BLOC 3 — Référence singleton, l'instance est créée à la première résolution.
const engine = WorkflowEngineSingleton.getInstance();

export class WorkflowEngineAdminService {
  /**
   * Liste les dead letters pour un tenant
   */
  static async listDeadLetters(tenantId: number, limit: number = 50, offset: number = 0) {
    return await db.select()
      .from(workflowDeadLetters)
      .where(eq(workflowDeadLetters.tenantId, tenantId))
      .limit(limit)
      .offset(offset)
      .orderBy(desc(workflowDeadLetters.createdAt));
  }

  /**
   * Retente une dead letter spécifique.
   *
   * ⚠️ BLOC 0 : le payload est validé via parseIncomingEvent.
   *  Si le payload n'est pas conforme au contrat, le retry échoue
   *  immédiatement avec une erreur explicite — pas de cast silencieux.
   */
  static async retryDeadLetter(tenantId: number, id: number) {
    const deadLetter = await db.query.workflowDeadLetters.findFirst({
      where: and(
        eq(workflowDeadLetters.id, id),
        eq(workflowDeadLetters.tenantId, tenantId)
      ),
    });

    if (!deadLetter) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Dead letter non trouvée" });
    }

    logger.info("[WorkflowEngineAdminService] Retrying dead letter", { deadLetterId: id, tenantId });

    await db.update(workflowDeadLetters)
      .set({ status: 'retrying' })
      .where(eq(workflowDeadLetters.id, id));

    try {
      // ✅ BLOC 0 : validation stricte du payload — aucun cast
      // Si la date est sérialisée en string, on la rétablit avant parse
      const rawPayload = deadLetter.payload;
      const normalizedPayload = WorkflowEngineAdminService.normalizeDeadLetterPayload(rawPayload);
      const event = parseIncomingEvent(normalizedPayload);

      await engine.handle(event);

      await db.update(workflowDeadLetters)
        .set({ status: 'resolved', resolvedAt: new Date() })
        .where(eq(workflowDeadLetters.id, id));

      const errorDetails = typeof deadLetter.error === 'string'
        ? JSON.parse(deadLetter.error)
        : null;

      return { success: true, executionId: errorDetails?.executionId ?? null };
    } catch (error: unknown) {
      logger.warn("[WorkflowEngineAdminService] Retry failed", { deadLetterId: id, error: getErrorMessage(error) });

      await db.update(workflowDeadLetters)
        .set({
          status: 'failed',
          error: JSON.stringify({
            ...(typeof deadLetter.error === 'string' ? JSON.parse(deadLetter.error) : {}),
            replayError: getErrorMessage(error),
          })
        })
        .where(eq(workflowDeadLetters.id, id));

      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Échec du rejeu : " + getErrorMessage(error)
      });
    }
  }

  /**
   * Supprime une dead letter
   */
  static async deleteDeadLetter(tenantId: number, id: number) {
    const result = await db.delete(workflowDeadLetters)
      .where(and(
        eq(workflowDeadLetters.id, id),
        eq(workflowDeadLetters.tenantId, tenantId)
      ))
      .returning();

    if (result.length === 0) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Dead letter non trouvée" });
    }

    return { success: true };
  }

  /**
   * Réhydrate un payload sérialisé (JSON) en objet conforme au contrat
   * IncomingEvent. Pas de cast unsafe : on construit un nouvel objet
   * via une copie shallow contrôlée. La validation finale est faite par
   * `parseIncomingEvent` (Zod) côté appelant.
   */
  private static normalizeDeadLetterPayload(payload: unknown): Record<string, unknown> {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Dead letter payload invalide (objet attendu)");
    }
    const obj: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      obj[key] = value;
    }
    const createdAt = obj.created_at;
    if (typeof createdAt === "string") {
      const parsed = new Date(createdAt);
      if (!Number.isNaN(parsed.getTime())) {
        obj.created_at = parsed;
      }
    }
    return obj;
  }
}
