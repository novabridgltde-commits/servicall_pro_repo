import { z } from "zod";
import { router } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import { tenantProcedure, managerProcedure } from "../procedures";
import * as twilioService from "../services/twilioService";
import { generateVoiceStreamToken } from "../services/twilioWebRTCService";
import { AuditService } from "../services/auditService";
import { logger } from "../infrastructure/logger";
import { ENV } from "../_core/env";

/**
 * Twilio Router - Centralisation de la téléphonie cloud, SMS et WhatsApp
 * Intégré avec l'Audit, le Scoring IA et le RGPD.
 */
export const twilioRouter = router({
  /**
   * Lancer un appel sortant (Humain ou IA)
   */
  initiateCall: tenantProcedure
    .input(
      z.object({
        toNumber: z.string(),
        prospectId: z.number().optional(),
        isAI: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Tenant ID is required",
          });
        }

        const webhookBase = (ENV.appUrl || "").replace(/\/$/, "");
        if (!webhookBase) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "APP_URL non configurée pour Twilio",
          });
        }

        const callSid = await twilioService.createOutboundCall({
          tenantId: ctx.tenantId!,
          to: input.toNumber,
          url: `${webhookBase}/api/twilio/incoming-call`,
          statusCallback: `${webhookBase}/api/twilio/call-status`,
        });

        await AuditService.log({
          tenantId: ctx.tenantId!,
          userId: ctx.user!.id,
          action: "CALL_INITIATED",
          resource: "call",
          resourceId: callSid,
          actorType: input.isAI ? "ai" : "human",
          source: "TWILIO",
          impactRGPD: true,
          metadata: {
            callSid,
            direction: "outbound",
            isAI: input.isAI,
            toNumber: input.toNumber,
          },
        });

        return { success: true, callSid };
      } catch (error: unknown) {
        logger.error("[TwilioRouter] Failed to initiate call", { error, input });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Impossible de lancer l'appel Twilio",
        });
      }
    }),

  /**
   * Envoyer un SMS
   */
  sendSMS: tenantProcedure
    .input(
      z.object({
        toNumber: z.string(),
        message: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!(ctx.tenantId!)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tenant ID is required",
        });
      }

      const messageSid = await twilioService.sendSms({
        tenantId: ctx.tenantId!,
        to: input.toNumber,
        body: input.message,
      });

      await AuditService.log({
        tenantId: ctx.tenantId!,
        userId: ctx.user!.id,
        action: "SMS_SENT",
        resource: "sms",
        resourceId: messageSid,
        actorType: "human",
        source: "TWILIO",
        impactRGPD: false,
        metadata: { messageSid, toNumber: input.toNumber },
      });

      return { success: true, messageSid };
    }),

  /**
   * Envoyer un message WhatsApp
   */
  sendWhatsApp: tenantProcedure
    .input(
      z.object({
        toNumber: z.string(),
        message: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!(ctx.tenantId!)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tenant ID is required",
        });
      }

      const messageSid = await twilioService.sendWhatsAppMessage({
        tenantId: ctx.tenantId!,
        to: input.toNumber,
        body: input.message,
      });

      await AuditService.log({
        tenantId: ctx.tenantId!,
        userId: ctx.user!.id,
        action: "WHATSAPP_SENT",
        resource: "whatsapp",
        resourceId: messageSid,
        actorType: "human",
        source: "TWILIO",
        impactRGPD: false,
        metadata: { messageSid, toNumber: input.toNumber },
      });

      return { success: true, messageSid };
    }),

  /**
   * Récupérer les détails d'un appel (Audit & Debug)
   */
  getCallDetails: managerProcedure
    .input(z.object({ callSid: z.string() }))
    .query(async ({ ctx, input }) => {
      if (!(ctx.tenantId!)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tenant ID is required",
        });
      }

      return twilioService.getCallDetails(ctx.tenantId!, input.callSid);
    }),

  /**
   * Terminer un appel en cours
   */
  terminateCall: tenantProcedure
    .input(z.object({ callSid: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (!(ctx.tenantId!)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tenant ID is required",
        });
      }

      await twilioService.endCall(input.callSid, ctx.tenantId!);
      return { success: true };
    }),

  /**
   * BLOC 6 — VOICE STREAM TOKEN
   * Génère un token sécurisé pour la transcription temps réel d'un appel spécifique.
   */
  getVoiceStreamToken: tenantProcedure
    .input(z.object({ callSid: z.string() }))
    .query(async ({ ctx, input }) => {
      if (!(ctx.tenantId!)) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }

      try {
        const token = generateVoiceStreamToken(input.callSid, ctx.tenantId!);
        return { token };
      } catch (error: unknown) {
        logger.error("[TwilioRouter] Failed to generate voice stream token", {
          error,
          callSid: input.callSid,
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la génération du token de streaming vocal",
        });
      }
    }),
});
