import { getErrorMessage } from "../types/result"
/**
 * LIVE CALL TRIGGER SERVICE
 * Déclenche les workflows au démarrage d'un appel entrant en temps réel
 *
 * ✅ BLOC 1 FIX :
 *   - Création de l'IncomingEvent UNIQUEMENT via createIncomingEvent
 *   - Aucun cast unsafe, aucun champ optionnel critique
 *   - userId toujours résolu avant exécution du workflow
 */

import { logger } from "../infrastructure/logger";
import { randomUUID } from "crypto";
import { resolveUserId } from "./workflowUserResolver";

export interface LiveCallTriggerPayload {
  callSid: string;
  callId?: number;
  tenantId: number;
  /**
   * userId explicite optionnel. Si absent/invalide, le service résout
   * automatiquement le system user du tenant avant de créer l'event.
   */
  userId?: number;
  from: string;
  to: string;
  direction: "inbound" | "outbound";
  prospect?: Record<string, unknown> | null;
  agentType?: "AI" | "HUMAN" | "BOTH";
}

export const LiveCallTriggerService = {
  /**
   * Déclenche le workflow "live.call.started" de manière asynchrone (fire-and-forget).
   * Ne bloque pas la réponse TwiML.
   */
  triggerAsync(payload: LiveCallTriggerPayload): void {
    void LiveCallTriggerService._trigger(payload).catch((err: unknown) => {
      logger.error("[LiveCallTrigger] Async trigger failed", {
        callSid: payload.callSid,
        error: err instanceof Error ? getErrorMessage(err) : String(err),
      });
    });
  },

  async _trigger(payload: LiveCallTriggerPayload): Promise<void> {
    let resolvedUserId: number | undefined;

    logger.info("[LiveCallTrigger] Triggering live.call.started workflow", {
      callSid: payload.callSid,
      callId: payload.callId,
      tenantId: payload.tenantId,
      direction: payload.direction,
    });

    try {
      // ✅ BLOC 3 — Singleton OBLIGATOIRE (pas de `new WorkflowEngine()`).
      const { WorkflowEngineSingleton } = await import("../workflow-engine/core/WorkflowEngineSingleton");
      const { Channel, EventType } = await import("../workflow-engine/types");
      const { createIncomingEvent } = await import("../workflow-engine/contracts/incomingEvent");

      const engine = WorkflowEngineSingleton.getInstance();
      resolvedUserId = await resolveUserId({
        tenantId: payload.tenantId,
        explicitUserId: payload.userId,
      });

      // ✅ BLOC 2 — Normalisation centralisée des events entrants.
      //   - inbound  → "call.received"
      //   - outbound → "call.completed"
      // EventType.INBOUND/OUTBOUND sont déjà les valeurs canoniques mais
      // on passe par normalizeEventType pour garantir : aucune string
      // d'event non validée ne sort de ce service.
      const { normalizeEventType } = await import("../../shared/eventTypes");
      const rawEventType = payload.direction === "inbound"
        ? EventType.INBOUND
        : EventType.OUTBOUND;
      const canonicalType = normalizeEventType(rawEventType);

      // ✅ BLOC 1 : création canonique via la factory unique avec userId résolu
      const event = createIncomingEvent({
        id: `live_call_${payload.callSid}_${randomUUID()}`,
        tenant_id: payload.tenantId,
        channel: Channel.CALL,
        type: canonicalType,
        source: payload.from,
        destination: payload.to,
        data: {
          callSid: payload.callSid,
          callId: payload.callId ?? null,
          prospect: payload.prospect ?? null,
          direction: payload.direction,
          agentType: payload.agentType ?? null,
        },
        metadata: {
          triggerType: "live.call.started",
          source: "liveCallTriggerService",
          userId: resolvedUserId,
        },
      });

      await engine.handle(event);

      logger.info("[LiveCallTrigger] Workflow triggered successfully", {
        callSid: payload.callSid,
        userId: resolvedUserId,
      });
    } catch (error: unknown) {
      logger.error("[LiveCallTrigger] Workflow engine error", {
        error: error instanceof Error ? getErrorMessage(error) : String(error),
        callSid: payload.callSid,
        userId: resolvedUserId,
      });
      throw error;
    }
  },
};
