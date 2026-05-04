/**
 * bullmq.connection.ts — Factory LAZY de connexion Redis pour BullMQ
 *
 * Règles strictes (cf. prompt CTO) :
 *  ❌ Aucun `new Redis(...)` ni `new Queue(...)` ici.
 *  ❌ Aucun side-effect au top-level.
 *  ❌ Aucun `process.exit()` — fallback gracieux si Redis absent.
 *  ✅ Lazy : appelée uniquement à la création d'une Queue/Worker.
 *  ✅ Retourne `null` si Redis désactivé → l'appelant désactive sa queue.
 */

import { isRedisEnabled, redisUrl } from "../../core/redis";
import { logger } from "../logger";

export interface BullMQConnectionOptions {
  host: string;
  port: number;
  password?: string;
  maxRetriesPerRequest: null;
  enableReadyCheck: false;
  lazyConnect?: boolean;
}

/**
 * Retourne des ConnectionOptions compatibles BullMQ, ou `null` si Redis désactivé.
 *
 * Les Queue/Worker BullMQ DOIVENT vérifier le retour :
 *   const conn = makeBullMQConnection();
 *   if (!conn) return null; // queue désactivée
 *   const q = new Queue("foo", { connection: conn });
 */
export function makeBullMQConnection(): BullMQConnectionOptions | null {
  if (!isRedisEnabled || !redisUrl) {
    logger.warn("[BullMQ] Redis non configuré — queues BullMQ désactivées");
    return null;
  }

  try {
    const url = new URL(redisUrl);
    return {
      host: url.hostname,
      port: parseInt(url.port || "6379", 10),
      password: url.password || undefined,
      // OBLIGATOIRES pour BullMQ :
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    };
  } catch (err: unknown) {
    logger.warn("[BullMQ] REDIS_URL invalide — queues désactivées", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
