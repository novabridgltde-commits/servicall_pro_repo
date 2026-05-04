/**
 * ============================================================================
 * REDIS CLIENT (compat layer)
 * ============================================================================
 * ⚠️ DÉPRÉCIÉ : Ce fichier est un proxy de compatibilité descendante.
 * La source de vérité est désormais : server/core/redis.ts
 *
 * Règles strictes (cf. prompt CTO) :
 *  ❌ Aucun `new Redis(...)` ici.
 *  ❌ Aucun side-effect au top-level.
 *  ✅ Toutes les connexions sont LAZY et centralisées.
 *  ✅ Si REDIS_URL est absent → fallback mémoire (les consommateurs gèrent le null).
 */

import {
  getRedisClient as getCoreRedisClient,
  connectRedis as coreConnectRedis,
  resetRedisClient as coreResetRedisClient,
} from "../../core/redis";
import { isRedisEnabled } from "../../_core/env";
import { logger } from "../../infrastructure/logger";

import type { Redis as RedisType } from "ioredis";

/**
 * @deprecated Utiliser getRedisClient() de server/core/redis.ts
 * Conservé en export pour ne pas casser les imports existants — toujours null
 * tant que personne n'a appelé connectRedis()/getRedisClient().
 */
export let redisClient: RedisType | null = null;

/**
 * Initialise (lazy) la connexion Redis.
 * - No-op si Redis désactivé / non configuré.
 * - Aucun process.exit() : on retourne au fallback mémoire en cas d'échec.
 *
 * @returns Le client Redis si actif, sinon `null`.
 */
export async function connectRedis(): Promise<RedisType | null> {
  await coreConnectRedis();
  redisClient = getCoreRedisClient();
  return redisClient;
}

/**
 * Retourne le client Redis ou `null` si désactivé.
 *
 * ⚠️ BREAKING (intentionnel mais sûr) : peut retourner `null`.
 * Tous les appelants doivent gérer ce cas avec un fallback mémoire.
 */
export function getRedisClient(): RedisType | null {
  if (!isRedisEnabled) {
    return null;
  }
  const c = getCoreRedisClient();
  redisClient = c;
  return c;
}

export function resetRedisClient(): void {
  void coreResetRedisClient();
  redisClient = null;
}

/**
 * Proxy de compatibilité.
 * Si Redis est désactivé, toute opération renverra une erreur explicite —
 * les modules modernes doivent vérifier `getRedisClient() !== null` avant usage.
 */
export const redis = new Proxy({} as RedisType, {
  get(_target, prop) {
    const client = getRedisClient();
    if (!client) {
      logger.warn("[redis.client] Accès au proxy redis sans Redis actif", { op: String(prop) });
      // Retourne un no-op fonction si la propriété est appelée comme méthode
      return () => {
        throw new Error(
          "[redis] Redis est désactivé (REDIS_URL absent ou DISABLE_REDIS=true). " +
            "Utilisez getRedisClient() et gérez le cas null."
        );
      };
    }
    const value = (client as any)[prop];
    return typeof value === "function" ? value.bind(client) : value;
  },
});
