/**
 * ============================================================================
 * REDIS CIRCUIT BREAKER — SERVICALL V10 (HARDENING)
 * ============================================================================
 *
 * Objectif :
 *  - Éviter le spam d'erreurs ECONNREFUSED en cascade lors d'une panne Redis.
 *  - Couper temporairement les tentatives Redis après N échecs consécutifs.
 *  - Permettre la reconnexion automatique après une fenêtre de cooldown.
 *
 * Pattern : Closed → Open (cooldown) → Half-Open (test) → Closed
 *
 * Usage standard :
 *
 *   if (!isRedisAvailable()) {
 *     return memoryFallback();
 *   }
 *   try {
 *     const result = await redis.get(key);
 *     recordSuccess();
 *     return result;
 *   } catch (err) {
 *     recordFailure();
 *     return memoryFallback();
 *   }
 */

import { logger } from "../infrastructure/logger";

// ─── Configuration ──────────────────────────────────────────────────────────
const FAILURE_THRESHOLD = 5; // échecs consécutifs avant ouverture
const COOLDOWN_MS = 5_000; // fenêtre de coupure (5s)
const LOG_THROTTLE_MS = 30_000; // throttle des logs (max 1 toutes les 30s)

// ─── State ──────────────────────────────────────────────────────────────────
let failureCount = 0;
let lastFailure = 0;
let circuitOpenedAt = 0;
let lastLogAt = 0;

/**
 * Indique si Redis peut être utilisé (circuit fermé).
 * Retourne false pendant la fenêtre de cooldown après seuil d'échecs atteint.
 */
export function isRedisAvailable(): boolean {
  const now = Date.now();

  if (failureCount >= FAILURE_THRESHOLD) {
    if (now - lastFailure < COOLDOWN_MS) {
      // Circuit OPEN
      if (now - lastLogAt > LOG_THROTTLE_MS) {
        logger.warn("[redisCircuit] Circuit OPEN — Redis indisponible, fallback mémoire actif", {
          failureCount,
          cooldownRemainingMs: COOLDOWN_MS - (now - lastFailure),
        });
        lastLogAt = now;
      }
      return false;
    }
    // Half-open : on autorise une tentative pour tester
    logger.info("[redisCircuit] Circuit HALF-OPEN — tentative de reconnexion");
  }

  return true;
}

/**
 * Enregistre un échec Redis.
 * Déclenche l'ouverture du circuit si le seuil est atteint.
 */
export function recordFailure(): void {
  failureCount++;
  lastFailure = Date.now();

  if (failureCount === FAILURE_THRESHOLD) {
    circuitOpenedAt = lastFailure;
    logger.error("[redisCircuit] 🔴 Circuit OPEN — seuil d'échecs atteint", {
      failureCount,
      threshold: FAILURE_THRESHOLD,
    });
  }
}

/**
 * Enregistre un succès Redis.
 * Réinitialise le compteur d'échecs (circuit fermé).
 */
export function recordSuccess(): void {
  if (failureCount > 0) {
    logger.info("[redisCircuit] ✅ Circuit CLOSED — Redis récupéré", {
      previousFailureCount: failureCount,
    });
  }
  failureCount = 0;
  circuitOpenedAt = 0;
}

/**
 * Snapshot de l'état du circuit pour observabilité (/health).
 */
export function getCircuitState(): {
  state: "closed" | "open" | "half-open";
  failureCount: number;
  lastFailure: number;
  openedAt: number;
} {
  const now = Date.now();
  let state: "closed" | "open" | "half-open" = "closed";

  if (failureCount >= FAILURE_THRESHOLD) {
    state = now - lastFailure < COOLDOWN_MS ? "open" : "half-open";
  }

  return {
    state,
    failureCount,
    lastFailure,
    openedAt: circuitOpenedAt,
  };
}

/**
 * Force le reset du circuit (utile pour tests).
 */
export function resetCircuit(): void {
  failureCount = 0;
  lastFailure = 0;
  circuitOpenedAt = 0;
  lastLogAt = 0;
}

/**
 * Helper unifié : exécute une opération Redis avec circuit breaker intégré.
 * Retourne le résultat du fallback si le circuit est ouvert ou si l'op échoue.
 */
export async function withRedisCircuit<T>(
  redisOp: () => Promise<T>,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (!isRedisAvailable()) {
    return await fallback();
  }
  try {
    const result = await redisOp();
    recordSuccess();
    return result;
  } catch (err) {
    recordFailure();
    logger.debug("[redisCircuit] Operation failed, using fallback", {
      error: err instanceof Error ? err.message : String(err),
    });
    return await fallback();
  }
}
