/**
 * AI CACHE SERVICE — V10 HARDENING
 * Cache L1 (mémoire) + L2 (Redis) avec circuit breaker.
 */
import { getRedisClient } from "../infrastructure/redis/redis.client";
import { isRedisAvailable, recordSuccess, recordFailure } from "../core/redisCircuit";
import { logger } from "../infrastructure/logger";
import crypto from "crypto";

interface MemEntry { value: string; expiresAt: number; }
const memoryCache = new Map<string, MemEntry>();
const MEM_MAX = 1000; // borne mémoire

function memGet(key: string): string | null {
  const e = memoryCache.get(key);
  if (!e) return null;
  if (e.expiresAt < Date.now()) { memoryCache.delete(key); return null; }
  return e.value;
}

function memSet(key: string, value: string, ttlSec: number): void {
  if (memoryCache.size >= MEM_MAX) {
    // éviction LRU simple : supprime le plus ancien
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
}

export class AICacheService {
  private static CACHE_TTL = 3600 * 24; // 24h
  private static PREFIX = "ai_cache:";

  private static generateKey(systemPrompt: string, userMessage: string, model: string): string {
    const hash = crypto
      .createHash("sha256")
      .update(`${systemPrompt}|${userMessage}|${model}`)
      .digest("hex");
    return `${this.PREFIX}${hash}`;
  }

  static async get(systemPrompt: string, userMessage: string, model: string): Promise<string | null> {
    const key = this.generateKey(systemPrompt, userMessage, model);

    // L1 : mémoire d'abord
    const memHit = memGet(key);
    if (memHit) {
      logger.debug("[AI Cache] L1 hit", { key });
      return memHit;
    }

    // L2 : Redis si dispo et circuit fermé
    if (!isRedisAvailable()) return null;
    const redis = getRedisClient();
    if (!redis) return null;
    try {
      const cached = await redis.get(key);
      recordSuccess();
      if (cached) {
        logger.debug("[AI Cache] L2 hit", { key });
        // remplit le L1
        memSet(key, cached, 300);
        return cached;
      }
      return null;
    } catch (error) {
      recordFailure();
      logger.warn("[AI Cache] Redis read failed, fallback memory only", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  static async set(
    systemPrompt: string,
    userMessage: string,
    model: string,
    response: string,
    ttl = this.CACHE_TTL
  ): Promise<void> {
    const key = this.generateKey(systemPrompt, userMessage, model);

    // Toujours écrire L1
    memSet(key, response, Math.min(ttl, 300));

    // L2 : Redis si dispo
    if (!isRedisAvailable()) return;
    const redis = getRedisClient();
    if (!redis) return;
    try {
      await redis.set(key, response, "EX", ttl);
      recordSuccess();
      logger.debug("[AI Cache] Set L1+L2", { key, ttl });
    } catch (error) {
      recordFailure();
      logger.warn("[AI Cache] Redis write failed, L1 only", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
