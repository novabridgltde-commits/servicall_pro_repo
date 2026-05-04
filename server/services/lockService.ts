import { getRedisClient } from "../core/redis";
import { logger } from "../infrastructure/logger";

/**
 * LOCK SERVICE - Gestion des verrous distribués via Redis
 * ✅ Garantit l'atomicité des opérations concurrentes sur un même ID d'appel (CallSid)
 */
export class LockService {
  private static DEFAULT_TTL = 10000; // 10 secondes par défaut

  /**
   * Acquiert un verrou pour une ressource donnée
   * @param resourceId Identifiant unique de la ressource (ex: callSid)
   * @param ttl Temps de vie du verrou en ms
   * @returns boolean true si le verrou est acquis, false sinon
   */
  static async acquireLock(resourceId: string, ttl: number = this.DEFAULT_TTL): Promise<boolean> {
    const redis = getRedisClient();
    const lockKey = `lock:${resourceId}`;
    
    // Utilisation de SET avec NX (Only if not exist) et PX (TTL en ms)
    // @ts-ignore - ioredis supporte ces arguments
    const result = await redis.set(lockKey, "locked", "PX", ttl, "NX");
    
    if (result === "OK") {
      logger.debug(`[LockService] Lock acquired for ${resourceId}`);
      return true;
    }
    
    return false;
  }

  /**
   * Libère un verrou
   * @param resourceId Identifiant unique de la ressource
   */
  static async releaseLock(resourceId: string): Promise<void> {
    const redis = getRedisClient();
    const lockKey = `lock:${resourceId}`;
    await redis.del(lockKey);
    logger.debug(`[LockService] Lock released for ${resourceId}`);
  }

  /**
   * Exécute une fonction de manière atomique sous un verrou
   * @param resourceId ID de la ressource
   * @param fn Fonction à exécuter
   * @param maxRetries Nombre de tentatives en cas de conflit
   */
  static async withLock<T>(
    resourceId: string, 
    fn: () => Promise<T>, 
    maxRetries: number = 5,
    retryDelay: number = 200
  ): Promise<T> {
    let attempts = 0;
    
    while (attempts < maxRetries) {
      if (await this.acquireLock(resourceId)) {
        try {
          return await fn();
        } finally {
          await this.releaseLock(resourceId);
        }
      }
      
      attempts++;
      if (attempts < maxRetries) {
        logger.warn(`[LockService] Conflict for ${resourceId}, retrying ${attempts}/${maxRetries}...`);
        await new Promise(resolve => setTimeout(resolve, retryDelay));
      }
    }
    
    throw new Error(`[LockService] Failed to acquire lock for ${resourceId} after ${maxRetries} attempts`);
  }
}
