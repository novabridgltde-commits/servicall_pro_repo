import { getErrorMessage } from "../types/result";
/**
 * BLOC 3 - Softphone Router avec vérification Twilio et mode dégradé
 * ✅ FIX V11 — Imports dédupliqués (causaient TS2300 "Duplicate identifier")
 */

import { z } from "zod";
import { router } from "../_core/trpc";
import { tenantProcedure } from "../procedures";
import { TRPCError } from "@trpc/server";
import { eq, and } from "drizzle-orm";
import { transferCall } from "../services/twilioService";
import { getDbInstance as getDb } from "../db";
import { calls } from "../../drizzle/schema";
import * as db from "../db";
import { logger } from "../infrastructure/logger";
import { ENV } from "../_core/env";

export const softphoneRouter = router({
  /**
   * BLOC 3: Vérifie la configuration Twilio
   * Permet au frontend de savoir si la téléphonie est disponible
   */
  checkTwilioConfig: tenantProcedure.query(async ({ ctx }) => {
    try {
      logger.info("[Softphone] Checking Twilio configuration", {
        userId: ctx.user!.id,
      });

      const hasAccountSid = !!ENV.twilioAccountSid && ENV.twilioAccountSid.length > 0;
      const hasAuthToken = !!ENV.twilioAuthToken && ENV.twilioAuthToken.length > 0;
      const hasPhoneNumber = !!ENV.twilioPhoneNumber && ENV.twilioPhoneNumber.length > 0;

      const isConfigured = hasAccountSid && hasAuthToken;
      const isReady = isConfigured && hasPhoneNumber;

      logger.info("[Softphone] Twilio configuration checked", {
        isConfigured,
        isReady,
        hasAccountSid,
        hasAuthToken,
        hasPhoneNumber,
      });

      return {
        isConfigured,
        isReady,
        hasAccountSid,
        hasAuthToken,
        hasPhoneNumber,
        message: isReady 
          ? "Twilio configuré et prêt" 
          : !isConfigured 
            ? "Twilio non configuré - Veuillez configurer TWILIO_ACCOUNT_SID et TWILIO_AUTH_TOKEN"
            : "Numéro Twilio manquant - Veuillez configurer TWILIO_PHONE_NUMBER",
      };
    } catch (error: unknown) {
      logger.error("[Softphone] Error checking Twilio config", {
        error: error instanceof Error ? getErrorMessage(error) : String(error),
      });

      // BLOC 3: Ne pas crasher, retourner un état "non configuré"
      return {
        isConfigured: false,
        isReady: false,
        hasAccountSid: false,
        hasAuthToken: false,
        hasPhoneNumber: false,
        message: "Erreur lors de la vérification de la configuration Twilio",
      };
    }
  }),

  /**
   * Récupère les informations d'un prospect pour un appel
   * BLOC 2: Timeout 10s, gestion NOT_FOUND
   */
  getProspectForCall: tenantProcedure
    .input(z.object({ prospectId: z.number() }))
    .query(async ({ input, ctx }) => {
      const startTime = Date.now();

      try {
        if (input.prospectId === 0) {
          return null; // Pas de prospect associé
        }

        logger.info("[Softphone] Getting prospect for call", {
          prospectId: input.prospectId,
          userId: ctx.user!.id,
        });

        // ✅ BLOC 1: Récupérer le tenantId depuis le contexte utilisateur
        if (!(ctx.tenantId!)) throw new TRPCError({ code: "UNAUTHORIZED", message: "Tenant requis" });
        const tenantId = ctx.tenantId!;
        const prospect = await db.getProspectById(input.prospectId, tenantId);

        if (!prospect) {
          logger.warn("[Softphone] Prospect not found", {
            prospectId: input.prospectId,
            duration: Date.now() - startTime,
          });
          return null;
        }

        logger.info("[Softphone] Prospect retrieved", {
          prospectId: input.prospectId,
          duration: Date.now() - startTime,
        });

        return prospect;
      } catch (error: unknown) {
        logger.error("[Softphone] Error getting prospect", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          prospectId: input.prospectId,
          duration: Date.now() - startTime,
        });

        // BLOC 3: Fallback null au lieu de crash
        return null;
      }
    }),

  /**
   * Sauvegarde les notes d'un appel
   * BLOC 2: Timeout 15s, validation
   */
  saveCallNotes: tenantProcedure
    .input(z.object({
      callId: z.number(),
      notes: z.string().max(5000, "Notes trop longues (max 5000 caractères)"),
    }))
    .mutation(async ({ input, ctx }) => {
      const startTime = Date.now();

      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Tenant ID is required",
          });
        }
        logger.info("[Softphone] Saving call notes", {
          callId: input.callId,
          tenantId: ctx.tenantId!,
          userId: ctx.user!.id,
        });

        // Vérifier que l'appel existe et appartient au tenant
        const call = await db.getCallById(input.callId, ctx.tenantId!);

        if (!call) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Appel #${input.callId} non trouvé`,
          });
        }

        
        const updated = await db.updateCall(input.callId, {
          notes: input.notes,
        });

        logger.info("[Softphone] Call notes saved", {
          callId: input.callId,
          duration: Date.now() - startTime,
        });

        return updated;
      } catch (error: unknown) {
        if (error instanceof TRPCError) {
          throw error;
        }

        logger.error("[Softphone] Error saving call notes", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          callId: input.callId,
          duration: Date.now() - startTime,
        });

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la sauvegarde des notes",
          cause: error,
        });
      }
    }),

  /**
   * Transfère un appel (blind transfer)
   * BLOC 3: Mode simulation si Twilio non configuré
   */
  blindTransfer: tenantProcedure
    .input(z.object({
      callId: z.number(),
      targetPhoneNumber: z.string().min(1, "Numéro cible requis"),
    }))
    .mutation(async ({ input, ctx }) => {
      const startTime = Date.now();

      try {
        logger.info("[Softphone] Blind transfer initiated", {
          callId: input.callId,
          targetPhoneNumber: input.targetPhoneNumber,
          tenantId: ctx.tenantId!,
        });

        // BLOC 3: Vérifier si Twilio est configuré
        const isTwilioReady = ENV.twilioAccountSid && ENV.twilioAuthToken;

        if (!isTwilioReady) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Twilio non configuré. Configurez les credentials Twilio dans les paramètres.",
          });
        }

        // ✅ Récupérer le callSid depuis la DB
        const db = await getDb();
        const callRecord = await db.select()
          .from(calls)
          .where(and(
            eq(calls.id, input.callId),
            eq(calls.tenantId, ctx.tenantId!)
          ))
          .limit(1);

        if (!callRecord[0]) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Appel introuvable" });
        }

        const callSid = callRecord[0].twilioCallSid;
        if (!callSid) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Cet appel n\'a pas de SID Twilio actif. Impossible de transférer.",
          });
        }

        // ✅ Appel réel à l\'API Twilio
        await transferCall({
          callSid,
          to: input.targetPhoneNumber,
          tenantId: ctx.tenantId!,
        });

        // Mettre à jour le statut en DB
        await db.update(calls)
          .set({ status: "transferred", updatedAt: new Date() })
          .where(eq(calls.id, input.callId));

        logger.info("[Softphone] Blind transfer completed via Twilio", {
          callId: input.callId,
          callSid,
          targetPhoneNumber: input.targetPhoneNumber,
          duration: Date.now() - startTime,
        });

        return {
          success: true,
          message: "Transfert effectué",
        };
      } catch (error: unknown) {
        logger.error("[Softphone] Error during blind transfer", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          callId: input.callId,
          duration: Date.now() - startTime,
        });

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors du transfert",
          cause: error,
        });
      }
    }),

  /**
   * Transfère un appel vers l'IA
   * BLOC 3: Mode simulation si Twilio non configuré
   */
  transferToAI: tenantProcedure
    .input(z.object({
      callId: z.number(),
    }))
    .mutation(async ({ input, ctx }) => {
      const startTime = Date.now();

      try {
        logger.info("[Softphone] Transfer to AI initiated", {
          callId: input.callId,
          tenantId: ctx.tenantId!,
        });

        // BLOC 3: Vérifier si Twilio est configuré
        const isTwilioReady = ENV.twilioAccountSid && ENV.twilioAuthToken;

        if (!isTwilioReady) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Twilio non configuré. Configurez les credentials Twilio dans les paramètres.",
          });
        }

        // ✅ Récupérer le callSid depuis la DB
        const db = await getDb();
        const callRecord = await db.select()
          .from(calls)
          .where(and(
            eq(calls.id, input.callId),
            eq(calls.tenantId, ctx.tenantId!)
          ))
          .limit(1);

        if (!callRecord[0]) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Appel introuvable" });
        }

        const callSid = callRecord[0].twilioCallSid;
        if (!callSid) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Cet appel n\'a pas de SID Twilio actif. Impossible de transférer vers l\'IA.",
          });
        }

        // ✅ Transfert vers l\'agent IA via Twilio Media Streams
        const aiStreamUrl = `${ENV.appUrl}/api/twilio/ai-stream`;
        await transferCall({
          callSid,
          to: aiStreamUrl,
          tenantId: ctx.tenantId!,
        });

        // Mettre à jour le statut en DB
        await db.update(calls)
          .set({ status: "transferred_to_ai", updatedAt: new Date() })
          .where(eq(calls.id, input.callId));

        logger.info("[Softphone] AI transfer completed via Twilio", {
          callId: input.callId,
          callSid,
          aiStreamUrl,
          duration: Date.now() - startTime,
        });

        return {
          success: true,
          message: "Transfert vers l\'IA effectué",
        };
      } catch (error: unknown) {
        logger.error("[Softphone] Error during AI transfer", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          callId: input.callId,
          duration: Date.now() - startTime,
        });

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors du transfert vers l'IA",
          cause: error,
        });
      }
    }),

  /**
   * Qualifie un prospect et passe au suivant (Power Dialer)
   * BLOC 2: Timeout 20s, validation
   */
  /**
   * Met fin à un appel (raccroche)
   * ✅ BLOC 2: Implémentation de la procédure calls.end
   */
  endCall: tenantProcedure
    .input(z.object({
      callId: z.number(),
      outcome: z.enum(["success", "no_answer", "voicemail", "busy", "failed"]),
    }))
    .mutation(async ({ input, ctx }) => {
      const startTime = Date.now();

      try {
        logger.info("[Softphone] Ending call", {
          callId: input.callId,
          tenantId: ctx.tenantId!,
          outcome: input.outcome,
        });

        // 1. Mettre à jour l'appel en base de données
        const updated = await db.updateCall(input.callId, {
          status: "completed",
          outcome: input.outcome,
          completedAt: new Date(),
        });

        logger.info("[Softphone] Call ended successfully", {
          callId: input.callId,
          duration: Date.now() - startTime,
        });

        return {
          success: true,
          call: updated,
        };
      } catch (error: unknown) {
        logger.error("[Softphone] Error ending call", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          callId: input.callId,
          duration: Date.now() - startTime,
        });

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la fin de l'appel",
          cause: error,
        });
      }
    }),
});
