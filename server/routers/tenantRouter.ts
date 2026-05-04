import { getErrorMessage } from "../types/result"
/**
 * Tenant Router - Gestion des tenants et changement de contexte
 * ✅ BLOC FINAL FIX: Typage strict et schémas de sortie
 */

import { router, protectedProcedure, tenantProcedure, adminProcedure } from "../procedures";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { switchTenant, initializeDefaultTenant, TenantService } from "../services/tenantService";
import { logger } from "../infrastructure/logger";
import { TenantDTOSchema } from "../../shared/dto/tenant.dto";
import { DTOMapperService } from "../services/dtoMapperService";

const faqItemSchema = z.object({
  question: z.string(),
  answer: z.string(),
}).passthrough();

const autoReplyChannelsSchema = z.object({
  messenger: z.boolean().optional(),
  instagram_dm: z.boolean().optional(),
  instagram_comment: z.boolean().optional(),
  tiktok_comment: z.boolean().optional(),
  linkedin_comment: z.boolean().optional(),
  twitter_mention: z.boolean().optional(),
}).partial();

export const channelSettingsSchema = z.object({
  autoReply: autoReplyChannelsSchema.optional(),
  messenger: z.object({
    enabled: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    tone: z.string().optional(),
    fallbackMessage: z.string().optional(),
  }).passthrough().optional(),
  instagram_dm: z.object({
    enabled: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    tone: z.string().optional(),
    fallbackMessage: z.string().optional(),
  }).passthrough().optional(),
  instagram_comment: z.object({
    enabled: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    tone: z.string().optional(),
    fallbackMessage: z.string().optional(),
  }).passthrough().optional(),
  tiktok_comment: z.object({
    enabled: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    tone: z.string().optional(),
    fallbackMessage: z.string().optional(),
  }).passthrough().optional(),
  linkedin_comment: z.object({
    enabled: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    tone: z.string().optional(),
    fallbackMessage: z.string().optional(),
  }).passthrough().optional(),
  twitter_mention: z.object({
    enabled: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    tone: z.string().optional(),
    fallbackMessage: z.string().optional(),
  }).passthrough().optional(),
}).passthrough();

export const whatsappAgentSchema = z.object({
  isActive: z.boolean().default(true),
  ownerWhatsappPhone: z.string().default(""),
  briefingTime: z.string().default("08:00"),
  twilioSid: z.string().default(""),
  twilioToken: z.string().default(""),
  capabilities: z.array(z.string()).default(["crm", "calendar", "briefing"]),
  updatedAt: z.string().nullable().default(null),
}).passthrough();

const whatsappAgentInputSchema = whatsappAgentSchema.omit({ updatedAt: true });

export const brandAISchema = z.object({
  aiRole: z.string().default(""),
  aiMission: z.string().default(""),
  tagline: z.string().default(""),
  tone: z.string().default("professional"),
  language: z.string().default("fr"),
  phoneNumber: z.string().default(""),
  email: z.string().default(""),
  address: z.string().default(""),
  businessHours: z.string().default(""),
  escalationMessage: z.string().default(""),
  websiteUrl: z.string().default(""),
  scrapedContent: z.string().default(""),
  customPricingText: z.string().default(""),
  customInstructions: z.string().default(""),
  includePricing: z.boolean().default(false),
  includeProducts: z.boolean().default(false),
  allowedTopics: z.array(z.string()).default([]),
  forbiddenTopics: z.array(z.string()).default([]),
  faqItems: z.array(faqItemSchema).default([]),
}).passthrough();

export const tenantSettingsSchema = z.object({
  phoneNumber: z.string().optional(),
  timezone: z.string().optional(),
  language: z.string().optional(),
  logo: z.string().optional(),
  branding: z.unknown().optional(),
  whatsappAgent: whatsappAgentSchema.optional(),
  brandAI: brandAISchema.optional(),
  brandAIConfig: brandAISchema.optional(),
  channelSettings: channelSettingsSchema.optional(),
}).passthrough();

const tenantSettingsPatchSchema = tenantSettingsSchema.partial();
const tenantUpdateSettingsInputSchema = tenantSettingsPatchSchema.pick({
  phoneNumber: true,
  timezone: true,
  language: true,
  logo: true,
  branding: true,
});

const tenantOutputSchema = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
  domain: z.string().nullable().optional(),
  logo: z.string().nullable().optional(),
  settings: tenantSettingsSchema.nullable().optional(),
  businessType: z.string().nullable().optional(),
  aiCustomScript: z.string().nullable().optional(),
  posProvider: z.string().nullable().optional(),
  posConfig: z.unknown().nullable().optional(),
  posSyncEnabled: z.boolean().nullable().optional(),
  isActive: z.boolean().nullable().optional(),
  brandAIConfig: brandAISchema.nullable().optional(),
  createdAt: z.date().nullable().optional(),
  updatedAt: z.date().nullable().optional(),
}).passthrough();

const userTenantListItemSchema = z.object({
  id: z.number(),
  name: z.string(),
  slug: z.string(),
  role: z.string().nullable(),
  isActive: z.boolean().nullable(),
});

const brandAIOutputSchema = brandAISchema.extend({
  channelSettings: channelSettingsSchema,
});

function parseTenantSettings(raw: unknown, tenantId?: number): z.infer<typeof tenantSettingsSchema> {
  try {
    return tenantSettingsSchema.parse(raw ?? {});
  } catch (error: unknown) {
    logger.error("[TenantRouter] Invalid tenant settings JSON", {
      tenantId,
      error: getErrorMessage(error),
    });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Configuration tenant invalide",
    });
  }
}

function parseTenantOutput(raw: unknown): z.infer<typeof tenantOutputSchema> {
  try {
    return tenantOutputSchema.parse(raw);
  } catch (error: unknown) {
    logger.error("[TenantRouter] Invalid tenant output", {
      error: getErrorMessage(error),
    });
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Réponse tenant invalide",
    });
  }
}

export const tenantRouter = router({
  /**
   * Récupère un tenant par son ID
   */
  getById: tenantProcedure
    .output(TenantDTOSchema)
    .query(async ({ ctx }) => {
      const tenant = await TenantService.getById(ctx.tenantId!);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant introuvable" });
      return DTOMapperService.mapTenant(tenant);
    }),

  /**
   * Liste tous les tenants de l'utilisateur
   */
  list: protectedProcedure
    .output(z.array(userTenantListItemSchema))
    .query(async ({ ctx }) => {
      const tenants = await TenantService.getUserTenants(ctx.user!.id);
      return tenants.map((tenant) => ({
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        role: tenant.role,
        isActive: tenant.isActive,
      }));
    }),

  /**
   * Crée un nouveau tenant
   */
  create: protectedProcedure
    .input(z.object({
      name: z.string().min(1),
      slug: z.string().min(1).regex(/^[a-z0-9-]+$/),
      phoneNumber: z.string().optional(),
      timezone: z.string().default("UTC"),
      language: z.string().default("fr"),
    }))
    .output(TenantDTOSchema)
    .mutation(async ({ ctx, input }) => {
      const settings = tenantSettingsSchema.parse({
        timezone: input.timezone,
        language: input.language,
        phoneNumber: input.phoneNumber,
      });

      const newTenant = await TenantService.create({
        name: input.name,
        slug: input.slug,
        settings,
      }, ctx.user!.id);

      if (!newTenant) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to create tenant" });
      return DTOMapperService.mapTenant(newTenant);
    }),

  /**
   * Met à jour un tenant existant
   */
  update: adminProcedure
    .input(z.object({
      name: z.string().optional(),
      settings: tenantUpdateSettingsInputSchema.optional(),
    }))
    .output(tenantOutputSchema)
    .mutation(async ({ ctx, input }) => {
      const tenantId = ctx.tenantId!;
      const tenant = await TenantService.getById(tenantId);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant introuvable" });

      const updateData: {
        name?: string;
        settings?: z.infer<typeof tenantSettingsSchema>;
      } = { name: input.name ?? undefined };

      if (input.settings) {
        const existingSettings = parseTenantSettings(tenant.settings, tenant.id);
        const inputSettings = tenantSettingsPatchSchema.parse(input.settings);
        updateData.settings = tenantSettingsSchema.parse({ ...existingSettings, ...inputSettings });
      }

      const updated = await TenantService.update(tenantId, updateData);
      if (!updated) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to update tenant" });

      return parseTenantOutput({
        ...updated,
        settings: updated.settings ?? undefined,
        businessType: updated.businessType ?? null,
        aiCustomScript: updated.aiCustomScript ?? null,
        brandAIConfig: updated.brandAIConfig ?? undefined,
      });
    }),

  /**
   * Obtenir la liste des tenants de l'utilisateur avec stats
   */
  getUserTenants: adminProcedure
    .output(z.object({
      tenants: z.array(userTenantListItemSchema),
      currentTenantId: z.number(),
    }))
    .query(async ({ ctx }) => {
      const tenants = await TenantService.getUserTenants(ctx.user!.id);
      return {
        tenants: tenants.map((tenant) => ({
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          role: tenant.role,
          isActive: tenant.isActive,
        })),
        currentTenantId: ctx.tenantId!,
      };
    }),

  /**
   * Obtenir le tenant actuel
   */
  getCurrentTenant: tenantProcedure
    .output(z.object({
      tenant: z.object({
        id: z.number(),
        name: z.string(),
        slug: z.string(),
        isActive: z.boolean().nullable(),
      }),
    }))
    .query(async ({ ctx }) => {
      const tenant = await TenantService.getById(ctx.tenantId!);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant introuvable" });

      return {
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          isActive: tenant.isActive,
        },
      };
    }),

  /**
   * Changer de tenant
   */
  switchTenant: protectedProcedure
    .input(z.object({ tenantId: z.number().int().positive() }))
    .output(z.object({ success: z.boolean(), tenantId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const result = await switchTenant(ctx.user!.id, input.tenantId, ctx.res!);
      if (!result.success) {
        throw new TRPCError({ code: "FORBIDDEN", message: result.error || "Impossible de changer de tenant" });
      }
      return { success: true, tenantId: input.tenantId };
    }),

  /**
   * Initialiser le tenant par défaut
   */
  initializeDefaultTenant: tenantProcedure
    .output(z.object({ success: z.boolean(), tenantId: z.number(), role: z.string().nullable() }))
    .mutation(async ({ ctx }) => {
      const result = await initializeDefaultTenant(ctx.user!.id, ctx.res!);
      if (!result) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Aucun tenant disponible" });
      }
      return { success: true, tenantId: result.tenantId, role: result.role };
    }),

  /**
   * Mettre à jour la configuration métier du tenant
   */
  updateBusinessConfig: adminProcedure
    .input(z.object({
      businessType: z.enum([
        "restaurant", "hotel", "real_estate", "clinic", "ecommerce", "artisan", "call_center", "generic"
      ]).optional(),
      aiCustomScript: z.string().optional(),
    }))
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await TenantService.update(ctx.tenantId!, {
        businessType: input.businessType,
        aiCustomScript: input.aiCustomScript,
      });
      return { success: true };
    }),

  /**
   * Récupérer la configuration métier du tenant
   */
  getBusinessConfig: tenantProcedure
    .output(z.object({
      businessType: z.string().nullable(),
      aiCustomScript: z.string().nullable(),
    }))
    .query(async ({ ctx }) => {
      const tenant = await TenantService.getById(ctx.tenantId!);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant not found" });

      return {
        businessType: tenant.businessType ?? null,
        aiCustomScript: tenant.aiCustomScript ?? null,
      };
    }),

  /**
   * Sauvegarde la configuration de l'Agent IA (WhatsApp Owner)
   */
  saveWhatsAppAgentConfig: adminProcedure
    .input(whatsappAgentInputSchema)
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const tenantId = ctx.tenantId!;
      const tenant = await TenantService.getById(tenantId);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant introuvable" });

      const existingSettings = parseTenantSettings(tenant.settings, tenant.id);
      const whatsappAgent = whatsappAgentSchema.parse({
        ...existingSettings.whatsappAgent,
        ...input,
        updatedAt: new Date().toISOString(),
      });
      const updatedSettings = tenantSettingsSchema.parse({
        ...existingSettings,
        whatsappAgent,
      });

      await TenantService.update(tenantId, { settings: updatedSettings });
      return { success: true };
    }),

  /**
   * Récupère la configuration de l'Agent IA (WhatsApp Owner)
   */
  getWhatsAppAgentConfig: tenantProcedure
    .output(whatsappAgentSchema)
    .query(async ({ ctx }) => {
      const tenant = await TenantService.getById(ctx.tenantId!);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant introuvable" });

      const settings = parseTenantSettings(tenant.settings, tenant.id);
      return whatsappAgentSchema.parse(settings.whatsappAgent ?? {});
    }),

  /**
   * Récupérer la configuration Brand AI du tenant
   */
  getBrandAIConfig: tenantProcedure
    .output(brandAIOutputSchema)
    .query(async ({ ctx }) => {
      const tenant = await TenantService.getById(ctx.tenantId!);
      if (!tenant) throw new TRPCError({ code: "NOT_FOUND", message: "Tenant introuvable" });

      const settings = parseTenantSettings(tenant.settings, tenant.id);
      const brandAI = brandAISchema.parse(settings.brandAI ?? settings.brandAIConfig ?? {});
      const channelSettings = channelSettingsSchema.parse(settings.channelSettings ?? {});

      return {
        ...brandAI,
        channelSettings,
      };
    }),
});
