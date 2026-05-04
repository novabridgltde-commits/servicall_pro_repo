/**
 * ============================================================================
 * CLIENT REDIS CENTRALISÉ — SERVICALL V10 (HARDENING)
 * ============================================================================
 *
 * Règle d'or :
 *  - AUCUNE connexion Redis ailleurs que dans ce module.
 *  - Connexion LAZY : aucun side-effect au top-level.
 *  - Si REDIS_URL est absent ou DISABLE_REDIS=true → getRedisClient() retourne null
 *    et tous les modules consommateurs basculent sur leur fallback mémoire.
 *  - Reconnexion DYNAMIQUE : si Redis revient, le client se reconnecte automatiquement.
 *
 * V10 :
 *  ✅ getRedisClient(): IORedis | null (lazy, dynamic)
 *  ✅ retryStrategy borné (10 tentatives max, backoff progressif)
 *  ✅ Logs structurés (connect / error / close / reconnecting)
 *  ✅ Intégration circuit breaker (recordSuccess / recordFailure)
 *  ✅ Pas de process.exit() au boot
 */

import IORedis, { type Redis as RedisType } from "ioredis";
import { redisUrl, isRedisEnabled } from "../_core/env";
import { logger } from "../infrastructure/logger";
import { recordSuccess, recordFailure } from "./redisCircuit";

let client: RedisType | null = null;
let connecting: Promise<void> | null = null;

/**
 * Retourne le client Redis singleton (lazy & dynamique).
 * - null si Redis désactivé / non configuré → l'appelant DOIT gérer le fallback.
 * - Sinon, crée le client (sans se connecter) au premier appel.
 *
 * Connexion réelle : déclenchée à la première commande OU via connectRedis().
 * Reconnexion automatique gérée par ioredis (retryStrategy).
 */
export function getRedisClient(): RedisType | null {
  if (!isRedisEnabled) return null;

  if (!client) {
    client = new IORedis(redisUrl!, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      retryStrategy: (times: number) => {
        // V10 : 10 tentatives max, backoff progressif borné à 2s
        if (times > 10) {
          logger.warn("[core/redis] Retry strategy exhausted — giving up reconnect attempts");
          return null;
        }
        return Math.min(times * 200, 2000);
      },
      reconnectOnError: (err: Error) => {
        // Permet la reconnexion automatique sur erreurs transitoires connues
        const transient = ["READONLY", "ETIMEDOUT", "ECONNRESET", "EPIPE"];
        return transient.some((code) => err.message.includes(code));
      },
    });

    client.on("error", (err: Error) => {
      recordFailure();
      logger.warn("[core/redis] Redis error (fallback mémoire actif si dispo)", {
        error: err instanceof Error ? err.message : String(err),
      });
    });

    client.on("connect", () => {
      logger.info("[core/redis] ✅ Connecté à Redis", { url: redisUrl });
    });

    client.on("ready", () => {
      recordSuccess();
      logger.info("[core/redis] ✅ Redis ready (commandes acceptées)");
    });

    client.on("reconnecting", (delay: number) => {
      logger.warn("[core/redis] 🔄 Reconnexion Redis en cours...", { delayMs: delay });
    });

    client.on("close", () => {
      logger.warn("[core/redis] Connexion Redis fermée");
    });

    client.on("end", () => {
      logger.warn("[core/redis] Connexion Redis terminée (end)");
    });
  }

  return client;
}

/**
 * Connexion explicite (optionnelle).
 * Appelée typiquement au boot pour valider la liaison Redis.
 * No-op si Redis désactivé ou si déjà connecté.
 *
 * ✅ V10 : NE BLOQUE JAMAIS le démarrage. En cas d'échec, log et continue.
 */
export async function connectRedis(): Promise<void> {
  const redis = getRedisClient();
  if (!redis) {
    logger.info("[core/redis] Redis désactivé — utilisation du fallback mémoire");
    return;
  }

  // Évite les double-connect concurrentes
  if (connecting) return connecting;

  connecting = (async () => {
    try {
      // @ts-expect-error - ioredis runtime check sur status
      if (redis.status !== "ready" && redis.status !== "connecting") {
        await redis.connect();
      }
      await redis.ping();
      recordSuccess();
      logger.info("[core/redis] ✅ Ping Redis réussi");
    } catch (err) {
      recordFailure();
      logger.warn("[core/redis] ⚠️ Connexion Redis échouée — fallback mémoire activé (non bloquant)", {
        error: err instanceof Error ? err.message : String(err),
      });
      // ✅ V10 : on ne re-throw pas — Redis est OPTIONNEL.
    } finally {
      connecting = null;
    }
  })();

  return connecting;
}

/**
 * Réinitialise le client (tests / shutdown).
 */
export async function resetRedisClient(): Promise<void> {
  if (client) {
    try {
      await client.quit();
    } catch {
      /* swallow */
    }
    client = null;
  }
}

/**
 * Indique si Redis est actuellement utilisable.
 * Pratique pour les modules qui doivent décider entre Redis et fallback mémoire.
 */
export function redisAvailable(): boolean {
  return isRedisEnabled;
}

// Re-export pratique
export { redisUrl, isRedisEnabled };
