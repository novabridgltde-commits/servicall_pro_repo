/**
 * PROSPECT ROUTER
 * ✅ Optimized with Redis Caching
 * ✅ Centralized Validation from shared/validation/crm
 */

import { router } from "../_core/trpc";
import { tenantProcedure, adminProcedure, managerProcedure } from "../procedures";
import * as db from "../db";
import { paginationInput, paginate } from "../_core/pagination";
import { count, eq, and } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { logger } from "../infrastructure/logger";
import { normalizeDbRecords, normalizeDbRecord } from "../_core/responseNormalizer";
import type { PaginatedResponse } from "../../shared/types/workflow";
import type { Prospect } from "../../shared/types/prospect";
import { cache, CACHE_KEYS } from "../services/cacheService";
import { 
  ProspectCreateSchema as createProspectSchema, 
  ProspectUpdateSchema as updateProspectSchema, 
  ProspectIdSchema as prospectIdSchema 
} from "../../shared/validation/crm";

// ✅ FIX 6 (V11) — Validation E.164 côté serveur (essentiel)
// Format strict : +[country code][number], total 8 à 15 chiffres après le +.
const E164_REGEX = /^\+[1-9]\d{7,14}$/;
function isValidE164(phone: string): boolean {
  if (!phone || typeof phone !== "string") return false;
  return E164_REGEX.test(phone.trim());
}

export const prospectRouter = router({
  /**
   * Liste les prospects d'un tenant
   */
  list: tenantProcedure
    .input(paginationInput)
    .query(async ({ input, ctx }): Promise<PaginatedResponse<Prospect>> => {
      const { page, limit } = input;
      const offset = (page - 1) * limit;
      
      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "ID du tenant requis" });
        }
        const cacheKey = CACHE_KEYS.PROSPECT_LIST(ctx.tenantId!, page);
        const cached = await cache.get(cacheKey);
        if (cached) {
          logger.info("[Prospect Router] Returning cached list", { tenantId: ctx.tenantId!, page });
          return cached as PaginatedResponse<Prospect>;
        }

        logger.info("[Prospect Router] Listing prospects paginated", {
          tenantId: ctx.tenantId!,
          userId: ctx.user!.id,
          page,
          limit
        });

        const userId = ctx.user!.role === "agent" ? ctx.user!.id : undefined;
        
        const [results, totalResult] = await Promise.all([
          db.getProspectsByTenant(ctx.tenantId!, limit, offset, userId),
          db.db.select({ value: count() })
            .from(db.prospects)
            .where(
              userId 
                ? and(eq(db.prospects.tenantId, ctx.tenantId!), eq(db.prospects.assignedTo, userId))
                : eq(db.prospects.tenantId, ctx.tenantId!)
            )
        ]);
        
        const normalizedData = normalizeDbRecords(results || []) as Prospect[];
        const response = paginate(normalizedData, totalResult[0]?.value ?? 0, input);

        // Cache for 30s
        await cache.set(cacheKey, response, { ttl: 30 });
        
        return response;
      } catch (error: unknown) {
        logger.error("[Prospect Router] Error listing prospects", { error, tenantId: ctx.tenantId! });
        return paginate([], 0, input);
      }
    }),

  /**
   * Récupère un prospect par ID
   */
  getById: tenantProcedure
    .input(prospectIdSchema)
    .query(async ({ input, ctx }): Promise<Prospect> => {
      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Tenant ID manquant" });
        }

        const prospect = await db.getProspectById(input.prospectId, ctx.tenantId!);
        
        if (!prospect) {
          throw new TRPCError({ 
            code: "NOT_FOUND",
            message: `Prospect #${input.prospectId} non trouvé`
          });
        }

        if (ctx.user!.role === "agent" && prospect.assignedTo !== ctx.user!.id) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Vous n'avez pas accès à ce prospect"
          });
        }
        
        return normalizeDbRecord(prospect) as Prospect;
      } catch (error: unknown) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la récupération du prospect",
        });
      }
    }),

  /**
   * Crée un nouveau prospect
   */
  create: tenantProcedure
    .input(createProspectSchema.omit({ tenantId: true }))
    .mutation(async ({ ctx, input }): Promise<Prospect> => {
      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "ID du tenant requis" });
        }
        logger.info("[Prospect Router] Creating prospect", { tenantId: ctx.tenantId! });
        
        const prospect = await db.createProspectOptimized(
          {
            ...input,
            tenantId: ctx.tenantId!,
          }
        );

        if (!prospect) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Échec de la création du prospect",
          });
        }

        // Invalidation du cache
        await cache.invalidate(`tenant:${ctx.tenantId!}:prospects:*`);
        await cache.invalidate(`tenant:${ctx.tenantId!}:dashboard:*`);
        
        return normalizeDbRecord(prospect) as Prospect;
      } catch (error: unknown) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la création du prospect",
        });
      }
    }),

  /**
   * Met à jour un prospect
   */
  update: tenantProcedure
    .input(updateProspectSchema)
    .mutation(async ({ input, ctx }) => {
      const { prospectId, ...data } = input;

      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "ID du tenant requis" });
        }
        const prospect = await db.getProspectById(prospectId, ctx.tenantId!);
        if (!prospect) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Prospect non trouvé" });
        }

        if (ctx.user!.role === "agent" && prospect.assignedTo !== ctx.user!.id) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Accès refusé" });
        }

        const updated = await db.updateProspect(prospectId, data, ctx.tenantId!);

        // Invalidation du cache
        await cache.invalidate(`tenant:${ctx.tenantId!}:prospects:*`);
        await cache.invalidate(`tenant:${ctx.tenantId!}:dashboard:*`);

        return updated;
      } catch (error: unknown) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la mise à jour",
        });
      }
    }),

  /**
   * Supprime un prospect
   */
  delete: adminProcedure
    .input(prospectIdSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        if (!(ctx.tenantId!)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "ID du tenant requis" });
        }
        const prospect = await db.getProspectById(input.prospectId, ctx.tenantId!);
        if (!prospect) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Prospect non trouvé" });
        }
        const result = await db.deleteProspect(input.prospectId, ctx.tenantId!);

        // Invalidation du cache
        await cache.invalidate(`tenant:${ctx.tenantId!}:prospects:*`);
        await cache.invalidate(`tenant:${ctx.tenantId!}:dashboard:*`);

        return result;
      } catch (error: unknown) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la suppression",
        });
      }
    }),

  /**
   * ✅ FIX 5 + FIX 6 (V11) — Import CSV batch
   *
   * FIX 5: remplace la boucle async N+1 côté frontend par un seul appel batch.
   *        Le client envoie l'ensemble des lignes en un seul payload.
   *
   * FIX 6: validation serveur obligatoire :
   *          - format E.164 strict
   *          - suppression doublons (par téléphone, dans le batch)
   *          - rejet des lignes invalides (skip avec compte)
   *
   * Aucun breaking change tRPC : nouvelle procédure ajoutée (pas de signature modifiée).
   */
  importMany: managerProcedure
    .input(z.object({
      rows: z.array(z.object({
        firstName: z.string().min(1).max(100).optional(),
        lastName: z.string().min(1).max(100).optional(),
        email: z.string().email().optional(),
        phone: z.string().min(1).max(32),
        company: z.string().max(200).optional(),
        notes: z.string().max(2000).optional(),
        source: z.string().max(50).optional(),
      })).min(1).max(5000),
    }))
    .mutation(async ({ ctx, input }) => {
      if (!(ctx.tenantId!)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "ID du tenant requis" });
      }

      const tenantId = ctx.tenantId!;
      const seenPhones = new Set<string>();
      const validRows: Array<typeof input.rows[number] & { phone: string }> = [];
      let skippedInvalidE164 = 0;
      let skippedDuplicates = 0;

      for (const row of input.rows) {
        const phone = (row.phone ?? "").trim();

        // FIX 6: rejet stricte des lignes hors E.164
        if (!isValidE164(phone)) {
          skippedInvalidE164++;
          continue;
        }

        // FIX 6: suppression doublons dans le batch courant
        if (seenPhones.has(phone)) {
          skippedDuplicates++;
          continue;
        }
        seenPhones.add(phone);

        validRows.push({ ...row, phone });
      }

      logger.info("[Prospect Router] CSV batch import", {
        tenantId,
        received: input.rows.length,
        valid: validRows.length,
        skippedInvalidE164,
        skippedDuplicates,
      });

      // Insertion batch — minimal patch, pas de refactor : on réutilise createProspectOptimized.
      let inserted = 0;
      const errors: Array<{ phone: string; error: string }> = [];
      for (const row of validRows) {
        try {
          const prospect = await db.createProspectOptimized({
            tenantId,
            firstName: row.firstName ?? "",
            lastName: row.lastName ?? "",
            email: row.email,
            phone: row.phone,
            company: row.company,
            notes: row.notes,
            source: row.source ?? "csv_import",
          } as any);
          if (prospect) inserted++;
        } catch (err: unknown) {
          errors.push({
            phone: row.phone,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // Invalidation du cache une seule fois (évite N+1 sur le cache aussi)
      await cache.invalidate(`tenant:${tenantId}:prospects:*`);
      await cache.invalidate(`tenant:${tenantId}:dashboard:*`);

      return {
        success: true,
        received: input.rows.length,
        inserted,
        skippedInvalidE164,
        skippedDuplicates,
        failed: errors.length,
        errors: errors.slice(0, 50), // tronçon raisonnable pour la réponse
      };
    }),

  /**
   * Get badge count for sidebar
   */
  getBadgeCount: tenantProcedure.query(async ({ ctx }) => {
    if (!(ctx.tenantId!)) throw new TRPCError({ code: "BAD_REQUEST" });
    try {
      const userId = ctx.user!.role === "agent" ? ctx.user!.id : undefined;
      
      const result = await db.db.select({ value: count() })
        .from(db.prospects)
        .where(
          userId 
            ? and(eq(db.prospects.tenantId, ctx.tenantId!), eq(db.prospects.assignedTo, userId))
            : eq(db.prospects.tenantId, ctx.tenantId!)
        );
      
      return result[0]?.value ?? 0;
    } catch (error: unknown) {
      logger.error("[Prospect Router] Error getting badge count", { error });
      return 0;
    }
  }),
});
