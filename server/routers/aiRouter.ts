import { AI_MODEL } from '../_core/aiModels';
/**
 * AI Router - Endpoints pour l'interaction avec l'IA conversationnelle
 * et la gestion des rôles IA (listModels, getModel, createModel, updateModel, deleteModel)
 * ✅ BLOC 2: Persistance en base de données (aiRoles table)
 */

import { z } from 'zod';
import { tenantProcedure, router } from '../procedures';
import { generateAIResponse, generateCompletion } from '../services/aiService';
import { logger } from "../infrastructure/logger";
import { TRPCError } from '@trpc/server';
import { eq, and, desc } from 'drizzle-orm';
import * as schema from "../../drizzle/schema";

// Schéma commun pour un rôle IA
const aiRoleSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  prompt: z.string().min(1),
  model: z.string().default("gpt-4"),
  temperature: z.number().min(0).max(1).default(0.7),
  isActive: z.boolean().default(true),
  // Voix & audio
  ttsVoice: z.enum(['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer']).default('alloy'),
  ttsSpeed: z.number().min(0.25).max(4.0).default(1.0),
  ttsPitch: z.number().min(0.5).max(2.0).default(1.0),
  ttsLanguage: z.enum(['fr', 'en', 'es', 'de', 'ar']).default('fr'),
  // Messages personnalisés
  greetingMessage: z.string().optional(),
  farewellMessage: z.string().optional(),
  holdMessage: z.string().optional(),
  transferMessage: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const aiRouter = router({
  /**
   * Liste tous les rôles IA d'un tenant
   */
  listModels: tenantProcedure
    .query(async ({ ctx }) => {
      const db = (await import("../db")).getDbInstance();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      const roles = await db.select()
        .from(schema.aiRoles)
        .where(eq(schema.aiRoles.tenantId, ctx.tenantId!))
        .orderBy(desc(schema.aiRoles.createdAt));

      return { roles, total: roles.length };
    }),

  /**
   * Récupère un rôle IA par ID
   */
  getModel: tenantProcedure
    .input(z.object({ modelId: z.number() }))
    .query(async ({ input, ctx }) => {
      const db = (await import("../db")).getDbInstance();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      const roles = await db.select()
        .from(schema.aiRoles)
        .where(and(
          eq(schema.aiRoles.id, input.modelId),
          eq(schema.aiRoles.tenantId, ctx.tenantId!)
        ))
        .limit(1);

      const role = roles[0];
      if (!role) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Rôle IA introuvable' });
      }
      return role;
    }),

  /**
   * Crée un nouveau rôle IA
   */
  createModel: tenantProcedure
    .input(aiRoleSchema)
    .mutation(async ({ input, ctx }) => {
      const db = (await import("../db")).getDbInstance();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      const [role] = await db.insert(schema.aiRoles).values({
        tenantId: ctx.tenantId!,
        name: input.name,
        description: input.description,
        prompt: input.prompt,
        model: input.model,
        temperature: input.temperature.toString(),
        isActive: input.isActive,
        ttsVoice: input.ttsVoice ?? 'alloy',
        ttsSpeed: (input.ttsSpeed ?? 1.0).toString(),
        ttsPitch: (input.ttsPitch ?? 1.0).toString(),
        ttsLanguage: input.ttsLanguage ?? 'fr',
        greetingMessage: input.greetingMessage,
        farewellMessage: input.farewellMessage,
        holdMessage: input.holdMessage,
        transferMessage: input.transferMessage,
        metadata: input.metadata || {},
      }).returning();

      logger.info('[AI Router] Rôle IA créé', { id: role.id, tenantId: ctx.tenantId! });
      return { success: true, role };
    }),

  /**
   * Met à jour un rôle IA existant
   */
  updateModel: tenantProcedure
    .input(aiRoleSchema.partial().extend({ modelId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = (await import("../db")).getDbInstance();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      const { modelId, ...updateData } = input;

      // Vérifier l'existence et l'appartenance
      const existing = await db.select()
        .from(schema.aiRoles)
        .where(and(
          eq(schema.aiRoles.id, modelId),
          eq(schema.aiRoles.tenantId, ctx.tenantId!)
        ))
        .limit(1);

      if (existing.length === 0) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Rôle IA introuvable' });
      }

      const [updated] = await db.update(schema.aiRoles)
        .set({
          ...(updateData.name !== undefined && { name: updateData.name }),
          ...(updateData.description !== undefined && { description: updateData.description }),
          ...(updateData.prompt !== undefined && { prompt: updateData.prompt }),
          ...(updateData.model !== undefined && { model: updateData.model }),
          ...(updateData.temperature !== undefined && { temperature: updateData.temperature.toString() }),
          ...(updateData.isActive !== undefined && { isActive: updateData.isActive }),
          ...(updateData.ttsVoice !== undefined && { ttsVoice: updateData.ttsVoice }),
          ...(updateData.ttsSpeed !== undefined && { ttsSpeed: updateData.ttsSpeed.toString() }),
          ...(updateData.ttsPitch !== undefined && { ttsPitch: updateData.ttsPitch.toString() }),
          ...(updateData.ttsLanguage !== undefined && { ttsLanguage: updateData.ttsLanguage }),
          ...(updateData.greetingMessage !== undefined && { greetingMessage: updateData.greetingMessage }),
          ...(updateData.farewellMessage !== undefined && { farewellMessage: updateData.farewellMessage }),
          ...(updateData.holdMessage !== undefined && { holdMessage: updateData.holdMessage }),
          ...(updateData.transferMessage !== undefined && { transferMessage: updateData.transferMessage }),
          ...(updateData.metadata !== undefined && { metadata: updateData.metadata }),
          updatedAt: new Date(),
        })
        .where(eq(schema.aiRoles.id, modelId))
        .returning();

      logger.info('[AI Router] Rôle IA mis à jour', { id: modelId });
      return { success: true, role: updated };
    }),

  /**
   * Supprime un rôle IA
   */
  deleteModel: tenantProcedure
    .input(z.object({ modelId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = (await import("../db")).getDbInstance();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      const result = await db.delete(schema.aiRoles)
        .where(and(
          eq(schema.aiRoles.id, input.modelId),
          eq(schema.aiRoles.tenantId, ctx.tenantId!)
        ))
        .returning();

      if (result.length === 0) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Rôle IA introuvable' });
      }

      logger.info('[AI Router] Rôle IA supprimé', { id: input.modelId });
      return { success: true };
    }),

  /**
   * Chat avec l'IA - Génère une réponse contextuelle
   */
  chat: tenantProcedure
    .input(
      z.object({
        message: z.string().min(1, 'Le message ne peut pas être vide'),
        context: z
          .object({
            prospectName: z.string().optional(),
            callReason: z.string().optional(),
            conversationHistory: z.array(z.object({
              role: z.enum(['user', 'assistant']),
              content: z.string(),
            })).optional(),
          })
          .optional(),
        model: z.enum(['gpt-4o-mini', 'gpt-4o', 'gemini-1.5-flash']).optional().default(AI_MODEL.DEFAULT), temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.tenantId!;

      try {
        logger.info('[AI Router] Chat request received', {
          userId: ctx.user!.id,
          tenantId: tenantId,
          messageLength: input.message.length,
          model: input.model,
        });

        let response: string;

        // Si un contexte spécifique est fourni, utiliser generateAIResponse
        if (input.context?.prospectName || input.context?.callReason) {
          response = await generateAIResponse(input.message, {
            tenantId: tenantId,
            prospectName: input.context.prospectName ?? 'Client',
            callReason: input.context.callReason || 'Demande générale',
            tenantName: ctx.user!.name ?? 'Servicall',
          });
        } else {
          // Sinon, utiliser generateCompletion pour une conversation générique
          const conversationHistory = input.context?.conversationHistory || [];

          // ✅ FIX #4 — Smart-Prompting tenant-aware (priorité aiRoles > blueprint > défaut)
          //   1. Si le tenant a un rôle IA actif (aiRoles.isActive=true), utiliser SON prompt
          //   2. Sinon, utiliser le blueprint correspondant à l'industrie (businessType)
          //   3. Sinon, fallback générique
          let systemPrompt = `Tu es un assistant IA professionnel pour un centre d'appels. Réponds de manière courtoise, concise et professionnelle en français.`;
          let promptSource: 'tenant_role' | 'blueprint' | 'default' = 'default';

          const db = (await import("../db")).getDbInstance();
          if (db) {
            // (1) Charger le rôle IA actif du tenant
            const activeRoles = await db.select()
              .from(schema.aiRoles)
              .where(and(
                eq(schema.aiRoles.tenantId, tenantId),
                eq(schema.aiRoles.isActive, true),
              ))
              .orderBy(desc(schema.aiRoles.updatedAt))
              .limit(1);

            if (activeRoles[0]?.prompt) {
              systemPrompt = activeRoles[0].prompt;
              promptSource = 'tenant_role';
              logger.info('[AI Router] Tenant aiRole applied', {
                tenantId,
                roleId: activeRoles[0].id,
                roleName: activeRoles[0].name,
              });
            } else {
              // (2) Fallback : blueprint d'industrie
              // ✅ FIX #10 — Canonical column: businessType (varchar) — same as schema.tenants
              const tenant = await db.select()
                .from(schema.tenants)
                .where(eq(schema.tenants.id, tenantId))
                .limit(1);

              const industry = tenant[0]?.businessType;
              if (industry) {
                try {
                  const blueprints = await import("../../shared/blueprints.json").then(m => m.default as Array<{ industry?: string; systemPrompt?: string }>);
                  const blueprint = blueprints.find((b) => b.industry === industry);
                  if (blueprint?.systemPrompt) {
                    systemPrompt = blueprint.systemPrompt;
                    promptSource = 'blueprint';
                    logger.info('[AI Router] Smart-Prompting (blueprint)', { tenantId, industry });
                  }
                } catch (err) {
                  logger.warn('[AI Router] Blueprint lookup failed', { tenantId, industry, err });
                }
              }
            }
          }

          // Construire le prompt avec l'historique
          let prompt = input.message;
          if (conversationHistory.length > 0) {
            const historyText = conversationHistory
              .map((msg) => `${msg.role === 'user' ? 'Utilisateur' : 'Assistant'}: ${msg.content}`)
              .join('\n');
            prompt = `${historyText}\nUtilisateur: ${input.message}`;
          }

          // ✅ FIX #9 — Propager tenantId pour activation BYOK automatique dans invokeLLM
          response = await generateCompletion({
            tenantId,
            prompt,
            systemPrompt,
            temperature: input.temperature,
            maxTokens: input.maxTokens,
            model: input.model,
          });

          logger.info('[AI Router] systemPrompt source', { tenantId, promptSource });
        }

        logger.info('[AI Router] Chat response generated', {
          userId: ctx.user!.id,
          tenantId: tenantId,
          responseLength: response.length,
        });

        return {
          success: true,
          response,
          model: input.model,
          timestamp: new Date().toISOString(),
        };
      } catch (error: unknown) {
        logger.error('[AI Router] Error generating chat response', error, {
          userId: ctx.user!.id,
          tenantId: tenantId,
        });

        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Impossible de générer une réponse IA',
          cause: error,
        });
      }
    }),

  /**
   * Retourne les profils de voix disponibles (OpenAI TTS)
   */
  getVoiceProfiles: tenantProcedure
    .query(() => {
      return [
        { id: 'alloy',   name: 'Alloy',   gender: 'neutre',   description: 'Voix équilibrée et polyvalente' },
        { id: 'echo',    name: 'Echo',    gender: 'masculin', description: 'Voix grave et posée' },
        { id: 'fable',   name: 'Fable',   gender: 'masculin', description: 'Voix expressive et narrative' },
        { id: 'onyx',    name: 'Onyx',    gender: 'masculin', description: 'Voix profonde et autoritaire' },
        { id: 'nova',    name: 'Nova',    gender: 'féminin',  description: 'Voix chaleureuse et amicale' },
        { id: 'shimmer', name: 'Shimmer', gender: 'féminin',  description: 'Voix douce et rassurante' },
      ];
    }),
});
