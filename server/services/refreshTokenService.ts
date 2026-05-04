/**
 * Refresh Token Service SÉCURISÉ — SERVICALL V8
 * ─────────────────────────────────────────────────────────────
 * ✅ Séparation JWT_ACCESS_SECRET (JWT_SECRET) / JWT_REFRESH_SECRET
 * ✅ Access token signé avec JWT_SECRET (15 min)
 * ✅ Refresh token signé avec JWT_REFRESH_SECRET (7 jours)
 * ✅ Rotation avec détection de réutilisation et invalidation en cascade (famille)
 * ✅ Persistance Redis + fallback mémoire
 * ✅ Audit log centralisé des événements d'authentification
 * ✅ Support KID pour rotation transparente des clés
 */

import { SignJWT, jwtVerify } from "jose";
import { nanoid } from "nanoid";
import { logger } from "../infrastructure/logger";
import { getRedisClient } from "../infrastructure/redis/redis.client";
import { isRedisAvailable, recordSuccess, recordFailure } from "../core/redisCircuit";
import { ENV } from "../_core/env";

// ─── Secrets séparés ────────────────────────────────────────────────────────

function getAccessSecret(): Uint8Array {
  const s = ENV.jwtSecret;
  if (!s || s.length < 32) throw new Error("[Auth] JWT_SECRET manquant ou trop court");
  return new TextEncoder().encode(s);
}

function getRefreshSecret(): Uint8Array {
  const s = ENV.jwtRefreshSecret;
  if (!s || s.length < 32) throw new Error("[Auth] JWT_REFRESH_SECRET manquant ou trop court");
  return new TextEncoder().encode(s);
}

// ─── Durées ─────────────────────────────────────────────────────────────────

const ACCESS_TOKEN_EXPIRY = "15m";
const REFRESH_TOKEN_EXPIRY = "7d";
const REFRESH_TOKEN_TTL_SEC = 7 * 24 * 60 * 60;

// ─── Types ──────────────────────────────────────────────────────────────────

export interface TokenPayload {
  userId: number;
  openId: string;
  tenantId?: number;
  role?: string;
}

interface RefreshTokenRecord {
  userId: number;
  tokenId: string;
  familyId: string;
  generation: number;
  expiresAt: string;
}

// ─── Fallback mémoire ────────────────────────────────────────────────────────

const memRefreshTokens = new Map<string, { value: string; expiresAt: number }>();
const memRevokedFamilies = new Set<string>();

function memSet(key: string, value: string, ttlSec: number): void {
  memRefreshTokens.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
}
function memGet(key: string): string | null {
  const entry = memRefreshTokens.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) { memRefreshTokens.delete(key); return null; }
  return entry.value;
}
function memDel(key: string): void { memRefreshTokens.delete(key); }

// ─── Helpers Redis/Mémoire ────────────────────────────────────────────────────

async function storeSet(key: string, value: string, ttlSec: number): Promise<void> {
  const redis = getRedisClient();
  if (redis && isRedisAvailable()) {
    try { await redis.setex(key, ttlSec, value); recordSuccess(); return; }
    catch (err) { recordFailure(); logger.warn("[refreshToken] Redis setex failed → memory fallback", { key }); }
  }
  memSet(key, value, ttlSec);
}

async function storeGet(key: string): Promise<string | null> {
  const redis = getRedisClient();
  if (redis && isRedisAvailable()) {
    try { const val = await redis.get(key); recordSuccess(); return val; }
    catch (err) { recordFailure(); logger.warn("[refreshToken] Redis get failed → memory fallback", { key }); }
  }
  return memGet(key);
}

async function storeDel(key: string): Promise<void> {
  const redis = getRedisClient();
  if (redis && isRedisAvailable()) {
    try { await redis.del(key); recordSuccess(); return; }
    catch (err) { recordFailure(); logger.warn("[refreshToken] Redis del failed → memory fallback", { key }); }
  }
  memDel(key);
}

async function familyIsRevoked(familyId: string): Promise<boolean> {
  const key = `revoked_family:${familyId}`;
  const val = await storeGet(key);
  return val !== null || memRevokedFamilies.has(familyId);
}

async function revokeFamily(familyId: string): Promise<void> {
  const key = `revoked_family:${familyId}`;
  await storeSet(key, "1", REFRESH_TOKEN_TTL_SEC);
  memRevokedFamilies.add(familyId);
  logger.warn("[refreshToken] Famille révoquée (réutilisation détectée)", { familyId });
}

// ─── Audit Log ───────────────────────────────────────────────────────────────

export type AuthEvent =
  | "login"
  | "logout"
  | "token_refreshed"
  | "token_reuse_detected"
  | "token_family_revoked"
  | "access_token_issued"
  | "refresh_token_issued"
  | "refresh_token_expired"
  | "refresh_token_invalid";

export async function logAuthEvent(
  event: AuthEvent,
  userId: number | null,
  meta: Record<string, unknown> = {}
): Promise<void> {
  logger.info(`[AuthAudit] ${event}`, { userId, ...meta });

  // Persistance DB asynchrone — ne bloque jamais le flux auth
  setImmediate(async () => {
    try {
      const { getDbInstance } = await import("../db");
      const { auditLogs } = await import("../../drizzle/schema-missing");
      const db = getDbInstance();
      if (!db) return;
      await db.insert(auditLogs).values({
        tenantId: (meta["tenantId"] as number) ?? 0,
        userId: userId ?? undefined,
        action: `auth.${event}`,
        details: meta as Record<string, unknown>,
        resource: "auth",
        ipAddress: (meta["ip"] as string) ?? null,
        userAgent: (meta["userAgent"] as string) ?? null,
        metadata: { event, ...meta },
      });
    } catch (err) {
      logger.warn("[AuthAudit] DB write failed (non-critical)", { event, err: err instanceof Error ? err.message : String(err) });
    }
  });
}

// ─── Access Token ────────────────────────────────────────────────────────────

/**
 * Génère un access token (15 min) signé avec JWT_SECRET.
 * ✅ Secret distinct du refresh token — séparation cryptographique.
 * ✅ KID="v1" pour support de rotation de clé transparente.
 */
export async function generateAccessToken(payload: TokenPayload): Promise<string> {
  const token = await new SignJWT({
    userId: payload.userId,
    openId: payload.openId,
    tenantId: payload.tenantId,
    role: payload.role,
  })
    .setProtectedHeader({ alg: "HS256", kid: "v1" })
    .setIssuedAt()
    .setExpirationTime(ACCESS_TOKEN_EXPIRY)
    .setJti(nanoid())
    .sign(getAccessSecret());   // ← JWT_SECRET

  await logAuthEvent("access_token_issued", payload.userId, {
    tenantId: payload.tenantId,
    role: payload.role,
  });

  return token;
}

/**
 * Vérifie un access token avec JWT_SECRET.
 */
export async function verifyAccessToken(token: string): Promise<TokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getAccessSecret(), { algorithms: ["HS256"] });
    return {
      userId: payload["userId"] as number,
      openId: payload["openId"] as string,
      tenantId: payload["tenantId"] as number | undefined,
      role: payload["role"] as string | undefined,
    };
  } catch {
    return null;
  }
}

// ─── Refresh Token ───────────────────────────────────────────────────────────

/**
 * Génère un refresh token (7 jours) signé avec JWT_REFRESH_SECRET.
 * ✅ Stockage Redis (+ fallback mémoire) avec TTL.
 * ✅ Système de famille pour invalidation en cascade lors de réutilisation.
 */
export async function generateRefreshToken(
  payload: TokenPayload,
  familyId?: string,
  generation: number = 0
): Promise<{ token: string; familyId: string; tokenId: string }> {
  const tokenId = nanoid();
  const resolvedFamilyId = familyId ?? nanoid();

  const record: RefreshTokenRecord = {
    userId: payload.userId,
    tokenId,
    familyId: resolvedFamilyId,
    generation,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SEC * 1000).toISOString(),
  };

  await storeSet(`refresh_token:${tokenId}`, JSON.stringify(record), REFRESH_TOKEN_TTL_SEC);

  const token = await new SignJWT({
    userId: payload.userId,
    openId: payload.openId,
    tokenId,
    familyId: resolvedFamilyId,
    generation,
  })
    .setProtectedHeader({ alg: "HS256", kid: "v1" })
    .setIssuedAt()
    .setExpirationTime(REFRESH_TOKEN_EXPIRY)
    .setJti(tokenId)
    .sign(getRefreshSecret());  // ← JWT_REFRESH_SECRET

  await logAuthEvent("refresh_token_issued", payload.userId, {
    tokenId,
    familyId: resolvedFamilyId,
    generation,
    tenantId: payload.tenantId,
  });

  return { token, familyId: resolvedFamilyId, tokenId };
}

/**
 * Vérifie un refresh token et applique la rotation sécurisée.
 *
 * ✅ Rotation : le token courant est invalidé, un nouveau pair est émis.
 * ✅ Détection de réutilisation : token déjà consommé → toute la famille est révoquée.
 *
 * Retourne null si le token est invalide, expiré, révoqué ou réutilisé.
 */
export async function verifyAndRotateRefreshToken(
  token: string,
  currentPayload: TokenPayload
): Promise<{ accessToken: string; refreshToken: string; familyId: string } | null> {
  try {
    const { payload } = await jwtVerify(token, getRefreshSecret(), { algorithms: ["HS256"] });

    const tokenId = payload.jti as string;
    const familyId = payload["familyId"] as string;
    const generation = (payload["generation"] as number) ?? 0;

    if (!tokenId || !familyId) {
      logger.warn("[refreshToken] Token sans tokenId ou familyId");
      return null;
    }

    // 1. Famille révoquée ?
    if (await familyIsRevoked(familyId)) {
      await logAuthEvent("token_family_revoked", currentPayload.userId, { familyId, tokenId });
      return null;
    }

    // 2. Token encore valide en store ?
    const storedStr = await storeGet(`refresh_token:${tokenId}`);
    if (!storedStr) {
      // Absent du store → déjà consommé → RÉUTILISATION DÉTECTÉE
      await logAuthEvent("token_reuse_detected", currentPayload.userId, { tokenId, familyId, generation });
      await revokeFamily(familyId);
      return null;
    }

    // 3. Consommer le token actuel
    await storeDel(`refresh_token:${tokenId}`);

    // 4. Émettre un nouveau pair (rotation)
    const newAccessToken = await generateAccessToken(currentPayload);
    const { token: newRefreshToken, familyId: newFamilyId } = await generateRefreshToken(
      currentPayload,
      familyId,
      generation + 1
    );

    await logAuthEvent("token_refreshed", currentPayload.userId, {
      oldTokenId: tokenId,
      familyId,
      generation: generation + 1,
      tenantId: currentPayload.tenantId,
    });

    return { accessToken: newAccessToken, refreshToken: newRefreshToken, familyId: newFamilyId };
  } catch (err) {
    await logAuthEvent("refresh_token_invalid", currentPayload.userId, {
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Révoque tous les refresh tokens d'un utilisateur (logout global).
 * Utilise tokensValidAfter en DB pour invalider tous les tokens antérieurs.
 */
export async function revokeAllUserRefreshTokens(userId: number): Promise<void> {
  try {
    const { getDbInstance } = await import("../db");
    const { users } = await import("../../drizzle/schema");
    const { eq } = await import("drizzle-orm");
    const db = getDbInstance();
    if (!db) return;
    await db.update(users).set({ tokensValidAfter: new Date() }).where(eq(users.id, userId));
    await logAuthEvent("logout", userId, { scope: "all_tokens_revoked" });
  } catch (err) {
    logger.error("[refreshToken] revokeAllUserRefreshTokens failed", { userId, err });
  }
}

/**
 * @deprecated Utiliser verifyAndRotateRefreshToken().
 * Conservé pour compatibilité descendante uniquement.
 */
export async function verifyRefreshToken(token: string): Promise<TokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getRefreshSecret(), { algorithms: ["HS256"] });
    const tokenId = payload.jti as string;
    const storedStr = await storeGet(`refresh_token:${tokenId}`);
    if (!storedStr) return null;
    return {
      userId: payload["userId"] as number,
      openId: payload["openId"] as string,
    };
  } catch {
    return null;
  }
}
