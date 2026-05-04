/**
 * AI PROVIDER ROUTER — tRPC endpoints pour la gestion multi-provider AI
 * Permet aux admins/owners de configurer via l'interface :
 *   - Clé Claude (BYOK) → byokRouter.saveKey({ provider: "claude", key })
 *   - Provider actif (openai | claude)
 *   - Mode de basculement (manual | auto | disabled)
 *   - Seuils du circuit-breaker
 */

import { router, tenantProcedure } from "../procedures";
import { z } from "zod";
import {
  getProviderStatuses,
  saveFailoverConfig,
  switchActiveProvider,
  invalidateFailoverCache,
  AVAILABLE_MODELS,
  type AIProvider,
} from "../services/aiProviderService";

export const aiProviderRouter = router({
  /**
   * Récupère le statut de tous les providers pour ce tenant.
   * Indique si les clés sont configurées, quel provider est actif, etc.
   */
  getStatus: tenantProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.tenantId!;
    return await getProviderStatuses(tenantId);
  }),

  /**
   * Liste les modèles disponibles par provider.
   */
  getAvailableModels: tenantProcedure.query(() => {
    return AVAILABLE_MODELS;
  }),

  /**
   * Bascule manuellement le provider actif.
   * Requiert mode = "manual" ou bascule le mode en manuel.
   */
  switchProvider: tenantProcedure
    .input(
      z.object({
        provider: z.enum(["openai", "claude"]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.tenantId!;
      await switchActiveProvider(tenantId, input.provider as AIProvider, "manual");
      return { success: true, activeProvider: input.provider };
    }),

  /**
   * Configure les paramètres du basculement automatique.
   */
  saveFailoverConfig: tenantProcedure
    .input(
      z.object({
        mode: z.enum(["manual", "auto", "disabled"]),
        activeProvider: z.enum(["openai", "claude"]).optional(),
        autoThresholdErrors: z.number().int().min(1).max(20).optional(),
        autoWindowSeconds: z.number().int().min(10).max(600).optional(),
        autoCooldownSeconds: z.number().int().min(30).max(3600).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.tenantId!;
      await saveFailoverConfig(tenantId, input);
      invalidateFailoverCache(tenantId);
      return { success: true };
    }),

  /**
   * Réinitialise les circuit-breakers (utile après correction d'une clé invalide).
   */
  resetCircuits: tenantProcedure.mutation(({ ctx }) => {
    const tenantId = ctx.tenantId!;
    invalidateFailoverCache(tenantId);
    return { success: true, message: "Circuit breakers reset" };
  }),
});
