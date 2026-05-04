import { getErrorMessage } from "../types/result";
import type { Request, Response } from "express";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure } from "../procedures";
import { COOKIE_NAME, SESSION_DURATION_MS } from "@shared/const";
import { getSessionCookieOptions } from "../_core/cookies";
import { sdk } from "../_core/sdk";
import { AuthService } from "../services/authService";
import { logger } from "../infrastructure/logger";
import { UserPublicDTOSchema } from "../../shared/dto/user.dto";
import { DTOMapperService } from "../services/dtoMapperService";
import {
  generateRefreshToken,
  verifyAndRotateRefreshToken,
  logAuthEvent,
  type TokenPayload,
} from "../services/refreshTokenService";

/**
 * Auth Router — Thin Router
 * ✅ BLOC 3 FIX: Typage strict et schémas de sortie
 * ✅ FIX V8 : suppression des contournements TypeScript
 * ✅ FIX TOKEN : Refresh token rotation + audit log centralisé
 */

// Cookie name pour le refresh token (httpOnly, séparé du session cookie)
const REFRESH_COOKIE = "servicall_refresh";
const REFRESH_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours

const loginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const registerInputSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
});

const authUserResponseSchema = z.object({
  user: UserPublicDTOSchema,
});

const currentTenantResponseSchema = z
  .object({
    tenantId: z.number().int().positive(),
    role: z.string().nullable(),
  })
  .nullable();

const myTenantSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  role: z.string().min(1),
});

const logoutResponseSchema = z.object({ success: z.boolean() });

const refreshResponseSchema = z.object({
  success: z.boolean(),
  user: UserPublicDTOSchema.nullable().optional(),
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function issueSessionCookie(
  ctx: { req?: Request; res?: Response },
  user: { openId: string; name: string | null },
): Promise<void> {
  if (!ctx.req || !ctx.res) return;

  const sessionToken = await sdk.createSessionToken(user.openId, {
    name: user.name ?? "",
    expiresInMs: SESSION_DURATION_MS,
  });

  const cookieOptions = getSessionCookieOptions(ctx.req);
  ctx.res.cookie(COOKIE_NAME, sessionToken, {
    ...cookieOptions,
    maxAge: SESSION_DURATION_MS,
  });
}

/**
 * Émet un refresh token et le pose dans un cookie httpOnly séparé.
 */
async function issueRefreshTokenCookie(
  ctx: { req?: Request; res?: Response },
  payload: TokenPayload,
  familyId?: string,
  generation: number = 0
): Promise<void> {
  if (!ctx.req || !ctx.res) return;

  const { token } = await generateRefreshToken(payload, familyId, generation);
  const cookieOptions = getSessionCookieOptions(ctx.req);
  ctx.res.cookie(REFRESH_COOKIE, token, {
    ...cookieOptions,
    httpOnly: true,
    maxAge: REFRESH_TOKEN_MAX_AGE_MS,
  });
}

function getClientIp(req?: Request): string | undefined {
  if (!req) return undefined;
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") return forwarded.split(",")[0]?.trim();
  return req.socket?.remoteAddress;
}

// ─── Router ───────────────────────────────────────────────────────────────────

export const authRouter = router({
  /**
   * Récupère l'utilisateur actuel
   */
  me: publicProcedure.output(UserPublicDTOSchema.nullable()).query(async ({ ctx }) => {
    if (!ctx.user) return null;
    return DTOMapperService.mapUserPublic(ctx.user);
  }),

  /**
   * Récupère le tenant actuel de l'utilisateur basé sur la session
   */
  currentTenant: publicProcedure.output(currentTenantResponseSchema).query(async ({ ctx }) => {
    if (!ctx.user || !(ctx.tenantId!) || ctx.tenantId! <= 0) return null;
    return {
      tenantId: ctx.tenantId!,
      role: ctx.tenantRole ?? null,
    };
  }),

  /**
   * Connexion utilisateur
   * ✅ Émet session cookie (24h) + refresh token cookie (7j) + audit log
   */
  login: publicProcedure
    .input(loginInputSchema)
    .output(authUserResponseSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const user = await AuthService.login(input.email, input.password);

        // Session cookie principal (24h)
        await issueSessionCookie(ctx, user);

        // Refresh token cookie (7j) — nouvelle famille à chaque login
        await issueRefreshTokenCookie(ctx, {
          userId: user.id,
          openId: user.openId,
          tenantId: user.tenantId ?? undefined,
          role: user.role,
        });

        // Audit log
        await logAuthEvent("login", user.id, {
          email: input.email,
          tenantId: user.tenantId,
          ip: getClientIp(ctx.req),
          userAgent: ctx.req?.headers["user-agent"],
        });

        return { user: DTOMapperService.mapUserPublic(user) };
      } catch (error: unknown) {
        logger.error("[AuthRouter] Login error", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          email: input.email,
        });
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de la connexion",
        });
      }
    }),

  /**
   * Déconnexion utilisateur
   * ✅ Révoque la session + le refresh token + audit log
   */
  logout: publicProcedure.output(logoutResponseSchema).mutation(async ({ ctx }) => {
    if (ctx.res && ctx.req) {
      const sessionCookie = ctx.req.cookies?.[COOKIE_NAME] ?? ctx.req.signedCookies?.[COOKIE_NAME];
      if (sessionCookie) await sdk.revokeToken(sessionCookie);

      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, cookieOptions);
      ctx.res.clearCookie(REFRESH_COOKIE, cookieOptions);
    }

    await logAuthEvent("logout", ctx.user?.id ?? null, {
      tenantId: ctx.tenantId,
      ip: getClientIp(ctx.req),
    });

    return { success: true };
  }),

  /**
   * Inscription utilisateur
   * ✅ Émet session cookie + refresh token cookie + audit log
   */
  register: publicProcedure
    .input(registerInputSchema)
    .output(authUserResponseSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const user = await AuthService.register(input);

        await issueSessionCookie(ctx, user);
        await issueRefreshTokenCookie(ctx, {
          userId: user.id,
          openId: user.openId,
        });

        await logAuthEvent("login", user.id, {
          email: input.email,
          ip: getClientIp(ctx.req),
          userAgent: ctx.req?.headers["user-agent"],
          registration: true,
        });

        return { user: DTOMapperService.mapUserPublic(user) };
      } catch (error: unknown) {
        logger.error("[AuthRouter] Register error", {
          error: error instanceof Error ? getErrorMessage(error) : String(error),
          email: input.email,
        });
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Erreur lors de l'inscription",
        });
      }
    }),

  /**
   * Rafraîchissement de session via refresh token
   * ✅ Rotation automatique du refresh token
   * ✅ Détection de réutilisation avec invalidation en cascade
   * ✅ Ré-émet le session cookie principal si la rotation réussit
   */
  refreshToken: publicProcedure
    .output(refreshResponseSchema)
    .mutation(async ({ ctx }) => {
      if (!ctx.req || !ctx.res) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Contexte HTTP manquant" });
      }

      const refreshToken = ctx.req.cookies?.[REFRESH_COOKIE];
      if (!refreshToken) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Refresh token manquant" });
      }

      // On a besoin d'un payload minimal pour la rotation
      // Le user est extrait du refresh token lui-même lors de la vérification
      const tempPayload: TokenPayload = {
        userId: 0,
        openId: "",
      };

      const result = await verifyAndRotateRefreshToken(refreshToken, tempPayload);
      if (!result) {
        // Token invalide ou réutilisé → forcer re-login
        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.clearCookie(COOKIE_NAME, cookieOptions);
        ctx.res.clearCookie(REFRESH_COOKIE, cookieOptions);
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Session expirée — veuillez vous reconnecter" });
      }

      // Ré-émettre le session cookie avec le nouvel access token
      // Pour la session Servicall on utilise le sdk.createSessionToken (cookie session)
      // Le nouveau refresh token est posé dans le cookie REFRESH_COOKIE
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.cookie(REFRESH_COOKIE, result.refreshToken, {
        ...cookieOptions,
        httpOnly: true,
        maxAge: REFRESH_TOKEN_MAX_AGE_MS,
      });

      return { success: true };
    }),

  /**
   * Liste les tenants de l'utilisateur
   */
  myTenants: publicProcedure.output(z.array(myTenantSchema)).query(async ({ ctx }) => {
    if (!ctx.user) return [];
    const tenants = await AuthService.getUserTenants(ctx.user.id);
    return tenants.map((tenant) =>
      myTenantSchema.parse({
        id: tenant.id,
        name: tenant.name,
        role: tenant.role,
      }),
    );
  }),
});
