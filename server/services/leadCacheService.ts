/**
 * LEAD CACHE SERVICE — V10 HARDENING
 * Cache L1 (mémoire) + L2 (Redis) avec circuit breaker.
 */
import { getRedisClient } from "../infrastructure/redis/redis.client";
import { isRedisAvailable, recordSuccess, recordFailure } from "../core/redisCircuit";
import { logger } from "../infrastructure/logger";
import crypto from "crypto";
import type { Business } from "./leadExtractionService";

interface MemEntry { value: string; expiresAt: number; }
const memoryCache = new Map<string, MemEntry>();
const MEM_MAX = 500;

function memGet(key: string): string | null {
  const e = memoryCache.get(key);
  if (!e) return null;
  if (e.expiresAt < Date.now()) { memoryCache.delete(key); return null; }
  return e.value;
}

function memSet(key: string, value: string, ttlSec: number): void {
  if (memoryCache.size >= MEM_MAX) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
}

export class LeadCacheService {
  private static CACHE_TTL = 3600 * 12; // 12h
  private static PREFIX = "lead_cache:";

  private static generateKey(params: Record<string, unknown>): string {
    const hash = crypto
      .createHash("sha256")
      .update(JSON.stringify(params))
      .digest("hex");
    return `${this.PREFIX}${hash}`;
  }

  static async get(params: Record<string, unknown>): Promise<{ businesses: Business[], total: number, provider: string } | null> {
    const key = this.generateKey(params);

    // L1
    const memHit = memGet(key);
    if (memHit) {
      try { return JSON.parse(memHit); } catch { /* fall-through */ }
    }

    // L2
    if (!isRedisAvailable()) return null;
    const redis = getRedisClient();
    if (!redis) return null;
    try {
      const cached = await redis.get(key);
      recordSuccess();
      if (cached) {
        memSet(key, cached, 300);
        return JSON.parse(cached);
      }
      return null;
    } catch (error) {
      recordFailure();
      logger.warn("[Lead Cache] Redis read failed, memory only", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  static async set(params: Record<string, unknown>, data: any): Promise<void> {
    const key = this.generateKey(params);
    const serialized = JSON.stringify(data);

    memSet(key, serialized, Math.min(this.CACHE_TTL, 300));

    if (!isRedisAvailable()) return;
    const redis = getRedisClient();
    if (!redis) return;
    try {
      await redis.set(key, serialized, "EX", this.CACHE_TTL);
      recordSuccess();
    } catch (error) {
      recordFailure();
      logger.warn("[Lead Cache] Redis write failed, L1 only", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
