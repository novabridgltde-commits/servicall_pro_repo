import { getErrorMessage } from "../../types/result";
/**
 * Cache Service — Gestion centralisée du cache
 * ✅ FIX Redis (CTO) : fallback mémoire propre, lazy, jamais de side-effect au top-level.
 *
 * Stratégie :
 * - Si Redis actif → SET/GET/INVALIDATE via Redis.
 * - Sinon → Map<string, { value: string; expiresAt: number }> en mémoire.
 * - Aucune erreur de connexion ne fait crasher l'app.
 */

import type { Redis } from "ioredis";
import { getRedisClient } from "../../core/redis";
import { logger } from "../logger";

interface MemoryEntry {
  value: string;
  expiresAt: number; // ms epoch, 0 = pas d'expiration
}

export class CacheService {
  private readonly DEFAULT_TTL = 300; // 5 minutes
  private readonly CACHE_STATS = new Map<string, { hits: number; misses: number }>();
  private readonly memory = new Map<string, MemoryEntry>();

  /**
   * NB : le constructeur peut accepter un client Redis pour rétro-compatibilité,
   * mais il est OPTIONNEL. La résolution Redis se fait à la demande via getRedisClient().
   */
  constructor(_redis?: Redis) {
    // Compat : on ignore l'argument — la source unique est getRedisClient()
  }

  private get redis(): Redis | null {
    return getRedisClient();
  }

  private memGet(key: string): string | null {
    const entry = this.memory.get(key);
    if (!entry) return null;
    if (entry.expiresAt && entry.expiresAt < Date.now()) {
      this.memory.delete(key);
      return null;
    }
    return entry.value;
  }

  private memSet(key: string, value: string, ttlSec: number): void {
    this.memory.set(key, {
      value,
      expiresAt: ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0,
    });
  }

  /**
   * Récupérer ou calculer une valeur en cache
   */
  async getOrCompute<T>(
    key: string,
    compute: () => Promise<T>,
    ttl: number = this.DEFAULT_TTL
  ): Promise<T> {
    try {
      const cached = await this.get<T>(key);
      if (cached !== null) return cached;

      const value = await compute();
      await this.set(key, value, ttl);
      return value;
    } catch (error: unknown) {
      logger.warn("[CacheService] Cache error, computing without cache", {
        key,
        error: getErrorMessage(error),
      });
      return await compute();
    }
  }

  /**
   * Récupérer une valeur du cache (sans calcul)
   */
  async get<T>(key: string): Promise<T | null> {
    // 1) Tentative Redis
    if (this.redis) {
      try {
        const cached = await this.redis.get(key);
        if (cached) {
          this.recordHit(key);
          return JSON.parse(cached) as T;
        }
        this.recordMiss(key);
        return null;
      } catch (error: unknown) {
        logger.warn("[CacheService] Redis get failed, falling back to memory", {
          key,
          error: getErrorMessage(error),
        });
        // fall-through vers mémoire
      }
    }

    // 2) Fallback mémoire
    const mem = this.memGet(key);
    if (mem) {
      this.recordHit(key);
      try {
        return JSON.parse(mem) as T;
      } catch {
        return mem as unknown as T;
      }
    }
    this.recordMiss(key);
    return null;
  }

  /**
   * Stocker une valeur en cache
   */
  async set<T>(key: string, value: T, ttl: number = this.DEFAULT_TTL): Promise<void> {
    const serialized = JSON.stringify(value);

    if (this.redis) {
      try {
        await this.redis.setex(key, ttl, serialized);
        return;
      } catch (error: unknown) {
        logger.warn("[CacheService] Redis set failed, using memory fallback", {
          key,
          error: getErrorMessage(error),
        });
      }
    }

    this.memSet(key, serialized, ttl);
  }

  /**
   * Invalider un pattern de cache
   */
  async invalidate(pattern: string): Promise<number> {
    if (this.redis) {
      try {
        const keys = await this.redis.keys(pattern);
        if (keys.length > 0) {
          await this.redis.del(...keys);
          return keys.length;
        }
        return 0;
      } catch (error: unknown) {
        logger.warn("[CacheService] Redis invalidate failed, using memory fallback", {
          pattern,
          error: getErrorMessage(error),
        });
      }
    }

    // Fallback mémoire (glob simple : * = wildcard)
    const regex = new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
    let count = 0;
    for (const k of this.memory.keys()) {
      if (regex.test(k)) {
        this.memory.delete(k);
        count++;
      }
    }
    return count;
  }

  /**
   * Vider tout le cache
   */
  async flush(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.flushdb();
      } catch (error: unknown) {
        logger.warn("[CacheService] Redis flush failed", { error: getErrorMessage(error) });
      }
    }
    this.memory.clear();
    logger.info("[CacheService] Cache flushed");
  }

  /**
   * Statistiques
   */
  getStats(): Record<string, { hits: number; misses: number; ratio: number | string }> {
    const stats: Record<string, any> = {};
    for (const [key, value] of this.CACHE_STATS.entries()) {
      const total = value.hits + value.misses;
      stats[key] = {
        ...value,
        ratio: total > 0 ? (value.hits / total * 100).toFixed(2) + "%" : "N/A",
      };
    }
    return stats;
  }

  resetStats(): void {
    this.CACHE_STATS.clear();
  }

  private recordHit(key: string): void {
    const prefix = key.split(":")[0];
    const stats = this.CACHE_STATS.get(prefix) || { hits: 0, misses: 0 };
    stats.hits++;
    this.CACHE_STATS.set(prefix, stats);
  }

  private recordMiss(key: string): void {
    const prefix = key.split(":")[0];
    const stats = this.CACHE_STATS.get(prefix) || { hits: 0, misses: 0 };
    stats.misses++;
    this.CACHE_STATS.set(prefix, stats);
  }
}

// ─── Singleton lazy ─────────────────────────────────────────────────────────
let cacheServiceInstance: CacheService | null = null;

/**
 * @deprecated L'argument `redis` est ignoré. Conservé pour compatibilité.
 */
export function initCacheService(_redis?: unknown): CacheService {
  if (!cacheServiceInstance) {
    cacheServiceInstance = new CacheService();
  }
  return cacheServiceInstance;
}

export function getCacheService(): CacheService {
  if (!cacheServiceInstance) {
    cacheServiceInstance = new CacheService();
  }
  return cacheServiceInstance;
}
