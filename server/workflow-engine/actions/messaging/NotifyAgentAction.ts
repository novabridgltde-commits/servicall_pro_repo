import { getErrorMessage } from "../../../types/result"
/**
 * NOTIFY AGENT ACTION — Implémentation réelle
 * Envoie une notification interne à un agent via :
 *  - channel "internal" → WebSocket broadcast (dashboard)
 *  - channel "email"    → sendEmail()
 *  - channel "sms"      → Twilio SMS
 *  - channel "push"     → WebSocket broadcast (fallback)
 */

import { z } from "zod";
import type { ActionHandler, ActionResult } from "../../types";
import type { FinalExecutionContext } from "../structured-types";
import { Logger } from "../../../infrastructure/logger";
import { sendEmail } from "../../../services/notificationService";
import { broadcastToTenant } from "../../../infrastructure/websocketBroadcast";
import { sendSms } from "../../../services/twilioService";
import { getDbInstance as getDb } from "../../../db";
import { users } from "../../../../drizzle/schema";
import { and, eq } from "drizzle-orm";

const NotifyAgentConfigSchema = z.object({
  agent_id: z.number().optional(),
  message: z.string().min(1, "Le message de notification est obligatoire"),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  channel: z.enum(["internal", "email", "sms", "push"]).default("internal"),
  subject: z.string().optional(),
});

type NotifyAgentConfig = z.infer<typeof NotifyAgentConfigSchema>;

interface NotifyAgentResult {
  method: string;
  recipient: string;
  status: string;
}

export class NotifyAgentAction implements ActionHandler<NotifyAgentConfig, FinalExecutionContext, NotifyAgentResult> {
  name = "notify_agent";
  private logger = new Logger("NotifyAgentAction");

  async execute(
    context: FinalExecutionContext,
    config: NotifyAgentConfig
  ): Promise<ActionResult<NotifyAgentResult>> {
    try {
      const validatedConfig = NotifyAgentConfigSchema.parse(config);

      const agentId = validatedConfig.agent_id ??
        (typeof context.variables.prospect === "object" && context.variables.prospect !== null
          ? (context.variables.prospect as Record<string, unknown>).assignedTo as number | undefined
          : undefined);

      const tenantId = context.tenantId as number;
      const message = validatedConfig.message;
      const channel = validatedConfig.channel;

      // ── Résoudre l'agent (email / téléphone) depuis la DB ──────────────
      let agentEmail: string | null = null;
      let agentPhone: string | null = null;
      let recipientLabel = agentId ? `agent_${agentId}` : "tenant_broadcast";

      if (agentId) {
        try {
          const db = await getDb();
          const agentRows = await db.select()
            .from(users)
            .where(and(eq(users.id, agentId), eq(users.tenantId, tenantId)))
            .limit(1);

          if (agentRows[0]) {
            agentEmail = agentRows[0].email ?? null;
            agentPhone = (agentRows[0] as Record<string, unknown>).phone as string | null ?? null;
            recipientLabel = agentEmail ?? recipientLabel;
          }
        } catch (dbErr) {
          this.logger.warn("Could not resolve agent from DB", { agentId, dbErr });
        }
      }

      // ── Dispatch selon le channel ────────────────────────────────────────
      switch (channel) {
        case "email":
          if (!agentEmail) {
            this.logger.warn("Agent email not found, falling back to internal broadcast", { agentId });
            await this.broadcastInternal(tenantId, agentId, message, validatedConfig.priority);
          } else {
            await sendEmail({
              to: agentEmail,
              subject: validatedConfig.subject ?? `[${validatedConfig.priority.toUpperCase()}] Notification Workflow`,
              text: message,
              tenantId,
            });
          }
          break;

        case "sms":
          if (!agentPhone) {
            this.logger.warn("Agent phone not found, falling back to internal broadcast", { agentId });
            await this.broadcastInternal(tenantId, agentId, message, validatedConfig.priority);
          } else {
            await sendSms({ to: agentPhone, body: message, tenantId });
          }
          break;

        case "internal":
        case "push":
        default:
          await this.broadcastInternal(tenantId, agentId, message, validatedConfig.priority);
          break;
      }

      this.logger.info("Agent notified", {
        agentId,
        channel,
        priority: validatedConfig.priority,
        tenantId,
      });

      return {
        success: true,
        data: {
          method: channel,
          recipient: recipientLabel,
          status: "sent",
        },
      };
    } catch (error: unknown) {
      this.logger.error("Failed to notify agent", { error });
      return {
        success: false,
        error: error instanceof Error ? getErrorMessage(error) : String(error),
      };
    }
  }

  private async broadcastInternal(
    tenantId: number,
    agentId: number | undefined,
    message: string,
    priority: string
  ): Promise<void> {
    await broadcastToTenant(tenantId, {
      type: "AGENT_NOTIFICATION",
      data: {
        agentId,
        message,
        priority,
        timestamp: new Date().toISOString(),
      },
    });
  }

  validate(config: Record<string, unknown>): boolean {
    try {
      NotifyAgentConfigSchema.parse(config);
      return true;
    } catch {
      return false;
    }
  }
}
