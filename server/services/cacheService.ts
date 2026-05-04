export const deleteCache = async (key: string) => { const redis = (await import("../core/redis")).getRedisClient(); if (redis) await redis.del(key); };
import { getErrorMessage } from "../types/result"
import type IORedis from 'ioredis';
import { getRedisClient, isRedisEnabled } from '../core/redis';
import { isRedisAvailable, recordFailure, recordSuccess } from '../core/redisCircuit';
import { logger } from "../infrastructure/logger";

// ✅ FIX Redis V10 (CTO) : Multi-layer cache (L1 mémoire + L2 Redis), circuit breaker, fallback gracieux.

/**
 * ============================================================================
 * CACHE SERVICE ENHANCED - Production-Ready Multi-Layer Cache (V10)
 * ============================================================================
 *
 * Architecture :
 *  - L1 : Mémoire (Map TTL court) — lecture prioritaire, latence ~0ms
 *  - L2 : Redis (TTL long) — persistant, partagé inter-instances
 *
 * Règles :
 *  - GET → L1 hit ? sinon L2 (avec circuit breaker) → backfill L1
 *  - SET → L1 + L2 (les 2 si Redis dispo, L1 seule sinon)
 *  - DELETE → L1 + L2
 *  - Si circuit OPEN → bypass Redis, L1 seul
 *
 * Hardening V10 :
 *  ✅ Circuit breaker intégré (pas de spam d'erreurs)
 *  ✅ L1 plafonné (LRU-light) pour éviter fuite mémoire
 *  ✅ Toutes opérations idempotentes et non-bloquantes
 */

// ============================================================================
// TYPES & INTERFACES
// ============================================================================

export interface CacheOptions {
  /** TTL en secondes (défaut: 300s = 5min) */
  ttl?: number;
  /** Tags pour invalidation groupée */
  tags?: string[];
  /** Namespace pour isolation */
  namespace?: string;
  /** Compression pour grandes valeurs (>1KB) */
  compress?: boolean;
  /** Stale-while-revalidate: retourner cache périmé pendant revalidation */
  staleWhileRevalidate?: boolean;
  /** Durée de validité du stale (défaut: 2x TTL) */
  staleTtl?: number;
  /** TTL L1 (mémoire) en secondes — défaut: min(60, ttl) */
  l1Ttl?: number;
}

export interface CacheMetrics {
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  errors: number;
  hitRate: number;
  l1Hits: number;
  l2Hits: number;
}

export interface CacheStrategy {
  name: string;
  defaultTtl: number;
  autoTags?: string[];
  swr?: boolean;
}

// ============================================================================
// STRATÉGIES DE CACHE PRÉDÉFINIES
// ============================================================================

export const CACHE_STRATEGIES: Record<string, CacheStrategy> = {
  STATIC: { name: 'static', defaultTtl: 86400, swr: false },
  LONG: { name: 'long', defaultTtl: 3600, swr: true },
  MEDIUM: { name: 'medium', defaultTtl: 300, swr: true },
  SHORT: { name: 'short', defaultTtl: 60, swr: false },
  NONE: { name: 'none', defaultTtl: 0, swr: false },
};

// ============================================================================
// CLÉS DE CACHE STRUCTURÉES
// ============================================================================

export const CACHE_KEYS = {
  DASHBOARD_STATS: (tenantId: number, timeRange: string) =>
    `tenant:${tenantId}:dashboard:stats:${timeRange}`,
  DASHBOARD_MANAGER: (tenantId: number, timeRange: string) =>
    `tenant:${tenantId}:dashboard:manager:${timeRange}`,
  DASHBOARD_CHARTS: (tenantId: number, chartType: string) =>
    `tenant:${tenantId}:dashboard:chart:${chartType}`,
  PROSPECT_LIST: (tenantId: number, page: number, filters?: string) =>
    `tenant:${tenantId}:prospects:list:${page}:${filters ?? 'all'}`,
  PROSPECT_DETAIL: (tenantId: number, prospectId: number) =>
    `tenant:${tenantId}:prospect:${prospectId}`,
  PROSPECT_COUNT: (tenantId: number) =>
    `tenant:${tenantId}:prospects:count`,
  CALLS_LIST: (tenantId: number, page: number) =>
    `tenant:${tenantId}:calls:list:${page}`,
  CALLS_STATS: (tenantId: number, period: string) =>
    `tenant:${tenantId}:calls:stats:${period}`,
  APPOINTMENTS_LIST: (tenantId: number, startDate: string, endDate: string) =>
    `tenant:${tenantId}:appointments:${startDate}:${endDate}`,
  APPOINTMENTS_UPCOMING: (tenantId: number) =>
    `tenant:${tenantId}:appointments:upcoming`,
  WORKFLOWS_ACTIVE: (tenantId: number) =>
    `tenant:${tenantId}:workflows:active`,
  WORKFLOW_DETAIL: (tenantId: number, workflowId: number) =>
    `tenant:${tenantId}:workflow:${workflowId}`,
  TENANT_CONFIG: (tenantId: number) => `tenant:${tenantId}:config`,
  TENANT_SETTINGS: (tenantId: number) => `tenant:${tenantId}:settings`,
  INDUSTRY_CONFIG: (tenantId: number) => `tenant:${tenantId}:industry:config`,
  USER_PERMISSIONS: (userId: number, tenantId: number) =>
    `user:${userId}:tenant:${tenantId}:permissions`,
  USER_PROFILE: (userId: number) => `user:${userId}:profile`,
  ANALYTICS_KPI: (tenantId: number, metric: string, period: string) =>
    `tenant:${tenantId}:analytics:${metric}:${period}`,
  TAG_TENANT: (tenantId: number) => `tag:tenant:${tenantId}`,
  TAG_PROSPECT: (tenantId: number) => `tag:tenant:${tenantId}:prospects`,
  TAG_CALL: (tenantId: number) => `tag:tenant:${tenantId}:calls`,
  TAG_APPOINTMENT: (tenantId: number) => `tag:tenant:${tenantId}:appointments`,
  TAG_WORKFLOW: (tenantId: number) => `tag:tenant:${tenantId}:workflows`,
  TAG_DASHBOARD: (tenantId: number) => `tag:tenant:${tenantId}:dashboard`,
};

// ============================================================================
// CACHE SERVICE CLASS
// ============================================================================

interface MemoryEntry {
  value: string;
  expiresAt: number; // 0 = no expiry
}

const L1_MAX_ENTRIES = 5_000; // plafond pour éviter fuite mémoire

class EnhancedCacheService {
  private metrics: CacheMetrics = {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    errors: 0,
    hitRate: 0,
    l1Hits: 0,
    l2Hits: 0,
  };
  private readonly TAG_PREFIX = 'tag:';
  private readonly TAG_SET_SUFFIX = ':members';

  // L1 : fallback mémoire (utilisé en complément ou en remplacement de Redis)
  private memory = new Map<string, MemoryEntry>();
  private memoryTags = new Map<string, Set<string>>();

  constructor() {
    // Aucun side-effect : tout est lazy.
  }

  /**
   * ✅ V10 : Accès dynamique via getter (anti-stale).
   * Permet la reconnexion dynamique si Redis revient.
   */
  private get redis(): IORedis | null {
    return getRedisClient();
  }

  // ─── Helpers L1 (mémoire) ──────────────────────────────────────────────────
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
    // LRU-light : si plafond atteint, supprime ~10% des plus anciennes
    if (this.memory.size >= L1_MAX_ENTRIES) {
      const toDelete = Math.floor(L1_MAX_ENTRIES * 0.1);
      const keys = this.memory.keys();
      for (let i = 0; i < toDelete; i++) {
        const k = keys.next().value;
        if (k) this.memory.delete(k);
      }
    }
    this.memory.set(key, {
      value,
      expiresAt: ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0,
    });
  }

  private memDel(key: string): void {
    this.memory.delete(key);
  }

  private memInvalidatePattern(pattern: string): number {
    const regex = new RegExp(
      '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'
    );
    let count = 0;
    for (const k of this.memory.keys()) {
      if (regex.test(k)) {
        this.memory.delete(k);
        count++;
      }
    }
    return count;
  }

  // ==========================================================================
  // INITIALIZATION
  // ==========================================================================

  async start() {
    if (isRedisEnabled) {
      const r = this.redis;
      if (r) {
        logger.info('[EnhancedCache] Multi-layer activé (L1 mémoire + L2 Redis lazy)');
      }
    } else {
      logger.info('[EnhancedCache] Redis désactivé — mode L1 mémoire seul');
    }
  }

  // ==========================================================================
  // CORE CACHE OPERATIONS (L1 → L2)
  // ==========================================================================

  /**
   * GET multi-layer :
   *  1. L1 (mémoire) : hit immédiat
   *  2. L2 (Redis) avec circuit breaker : hit + backfill L1
   *  3. miss
   */
  async get<T>(key: string, options?: CacheOptions): Promise<T | null> {
    const fullKey = this.buildKey(key, options?.namespace);

    // ─── L1 : mémoire ───────────────────────────────────────────────────────
    const memData = this.memGet(fullKey);
    if (memData !== null) {
      this.metrics.hits++;
      this.metrics.l1Hits++;
      this.updateHitRate();
      try {
        const parsed = JSON.parse(memData);
        return parsed.value as T;
      } catch {
        return memData as unknown as T;
      }
    }

    // ─── L2 : Redis (avec circuit breaker) ──────────────────────────────────
    const r = this.redis;
    if (r && isRedisAvailable()) {
      try {
        const data = await r.get(fullKey);
        recordSuccess();
        if (data === null) {
          this.metrics.misses++;
          this.updateHitRate();
          return null;
        }
        // Backfill L1
        const l1Ttl = options?.l1Ttl ?? Math.min(60, options?.ttl ?? 300);
        this.memSet(fullKey, data, l1Ttl);

        this.metrics.hits++;
        this.metrics.l2Hits++;
        this.updateHitRate();
        const parsed = JSON.parse(data);
        if (options?.staleWhileRevalidate && parsed._stale) {
          logger.debug('[EnhancedCache] Returning stale data', { key: fullKey });
        }
        return parsed.value as T;
      } catch (error: unknown) {
        recordFailure();
        logger.warn('[EnhancedCache] Redis get failed → L1-only', {
          key: fullKey,
          error: getErrorMessage(error),
        });
        this.metrics.errors++;
      }
    }

    this.metrics.misses++;
    this.updateHitRate();
    return null;
  }

  /**
   * SET multi-layer : écrit L1 + L2 (best-effort sur L2).
   */
  async set(key: string, value: unknown, options?: CacheOptions): Promise<void> {
    const fullKey = this.buildKey(key, options?.namespace);
    const ttl = options?.ttl ?? (CACHE_STRATEGIES['MEDIUM']?.defaultTtl ?? 300);
    if (ttl === 0) return;

    const payload = { value, _cached_at: Date.now(), _stale: false };
    const serialized = JSON.stringify(payload);

    // ─── L1 : mémoire (toujours) ────────────────────────────────────────────
    const l1Ttl = options?.l1Ttl ?? Math.min(60, ttl);
    this.memSet(fullKey, serialized, l1Ttl);
    this.metrics.sets++;

    if (options?.tags && options.tags.length > 0) {
      for (const tag of options.tags) {
        const tagKey = `${this.TAG_PREFIX}${tag}${this.TAG_SET_SUFFIX}`;
        let set = this.memoryTags.get(tagKey);
        if (!set) {
          set = new Set();
          this.memoryTags.set(tagKey, set);
        }
        set.add(fullKey);
      }
    }

    // ─── L2 : Redis (best-effort, avec circuit breaker) ─────────────────────
    const r = this.redis;
    if (r && isRedisAvailable()) {
      try {
        await r.setex(fullKey, ttl, serialized);
        recordSuccess();
        if (options?.tags && options.tags.length > 0) {
          await this.addToTags(fullKey, options.tags);
        }
        if (options?.staleWhileRevalidate) {
          const staleTtl = options.staleTtl ?? ttl * 2;
          await r.setex(
            `${fullKey}:stale`,
            staleTtl,
            JSON.stringify({ ...payload, _stale: true })
          );
        }
      } catch (error: unknown) {
        recordFailure();
        logger.warn('[EnhancedCache] Redis set failed (L1 only)', {
          key: fullKey,
          error: getErrorMessage(error),
        });
        this.metrics.errors++;
      }
    }
  }

  /**
   * Récupérer ou calculer une valeur (pattern cache-aside)
   */
  async getOrSet<T>(
    key: string,
    fn: () => Promise<T>,
    options?: CacheOptions
  ): Promise<T> {
    const cached = await this.get<T>(key, options);
    if (cached !== null) return cached;

    const value = await fn();
    await this.set(key, value, options);
    return value;
  }

  // ==========================================================================
  // INVALIDATION
  // ==========================================================================

  async delete(key: string, namespace?: string): Promise<void> {
    const fullKey = this.buildKey(key, namespace);

    // L1 toujours
    this.memDel(fullKey);
    this.memDel(`${fullKey}:stale`);

    // L2 best-effort
    const r = this.redis;
    if (r && isRedisAvailable()) {
      try {
        await r.del(fullKey);
        await r.del(`${fullKey}:stale`);
        recordSuccess();
      } catch (error: unknown) {
        recordFailure();
        logger.warn('[EnhancedCache] Redis delete failed (L1 ok)', {
          key: fullKey,
          error: getErrorMessage(error),
        });
        this.metrics.errors++;
      }
    }
    this.metrics.deletes++;
  }

  async invalidate(pattern: string): Promise<number> {
    let total = 0;

    // L1
    total += this.memInvalidatePattern(pattern);

    // L2
    const r = this.redis;
    if (r && isRedisAvailable()) {
      try {
        const keys = await r.keys(pattern);
        if (keys.length > 0) {
          await r.del(...keys);
          total += keys.length;
        }
        recordSuccess();
      } catch (error: unknown) {
        recordFailure();
        logger.warn('[EnhancedCache] Redis invalidate failed', {
          pattern,
          error: getErrorMessage(error),
        });
        this.metrics.errors++;
      }
    }

    this.metrics.deletes += total;
    return total;
  }

  async invalidateTenant(tenantId: number): Promise<number> {
    return await this.invalidate(`tenant:${tenantId}:*`);
  }

  async invalidateByTag(tag: string): Promise<number> {
    const tagKey = `${this.TAG_PREFIX}${tag}${this.TAG_SET_SUFFIX}`;
    let count = 0;

    // L2
    const r = this.redis;
    if (r && isRedisAvailable()) {
      try {
        const members = await r.smembers(tagKey);
        if (members.length > 0) {
          await r.del(...members);
          await r.del(tagKey);
          count += members.length;
          // miroir L1
          for (const m of members) this.memDel(m);
        }
        recordSuccess();
      } catch (error: unknown) {
        recordFailure();
        logger.warn('[EnhancedCache] Redis invalidateByTag failed', {
          tag,
          error: getErrorMessage(error),
        });
        this.metrics.errors++;
      }
    }

    // L1 toujours
    const set = this.memoryTags.get(tagKey);
    if (set && set.size > 0) {
      for (const k of set) {
        this.memDel(k);
        count++;
      }
      this.memoryTags.delete(tagKey);
    }

    this.metrics.deletes += count;
    return count;
  }

  async invalidateByTags(tags: string[]): Promise<number> {
    let total = 0;
    for (const tag of tags) {
      total += await this.invalidateByTag(tag);
    }
    return total;
  }

  // ==========================================================================
  // TAG MANAGEMENT
  // ==========================================================================

  private async addToTags(key: string, tags: string[]): Promise<void> {
    const r = this.redis;
    if (!r || !isRedisAvailable()) return;
    try {
      for (const tag of tags) {
        const tagKey = `${this.TAG_PREFIX}${tag}${this.TAG_SET_SUFFIX}`;
        await r.sadd(tagKey, key);
      }
      recordSuccess();
    } catch (error: unknown) {
      recordFailure();
      logger.warn('[EnhancedCache] AddToTags error (non-fatal)', {
        error: getErrorMessage(error),
        key,
        tags,
      });
    }
  }

  // ==========================================================================
  // UTILITIES
  // ==========================================================================

  private buildKey(key: string, namespace?: string): string {
    return namespace ? `${namespace}:${key}` : key;
  }

  private updateHitRate(): void {
    const total = this.metrics.hits + this.metrics.misses;
    this.metrics.hitRate = total > 0 ? (this.metrics.hits / total) * 100 : 0;
  }

  getMetrics(): CacheMetrics {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics = {
      hits: 0,
      misses: 0,
      sets: 0,
      deletes: 0,
      errors: 0,
      hitRate: 0,
      l1Hits: 0,
      l2Hits: 0,
    };
  }

  /**
   * Vérifier la santé de Redis (ping).
   */
  async healthCheck(): Promise<boolean> {
    const r = this.redis;
    if (!r) return false;
    if (!isRedisAvailable()) return false;
    try {
      const result = await r.ping();
      recordSuccess();
      return result === 'PONG';
    } catch (error: unknown) {
      recordFailure();
      logger.warn('[EnhancedCache] Health check failed', {
        error: getErrorMessage(error),
      });
      return false;
    }
  }

  async close(): Promise<void> {
    // Ne ferme PAS le client partagé — c'est core/redis.ts qui gère le cycle de vie.
    logger.debug('[EnhancedCache] close() no-op (cycle de vie centralisé)');
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

export const cache = new EnhancedCacheService();

export const get = cache.get.bind(cache);
export const set = cache.set.bind(cache);
export const getOrSet = cache.getOrSet.bind(cache);
export const del = cache.delete.bind(cache);
export const invalidate = cache.invalidate.bind(cache);
export const invalidateTenant = cache.invalidateTenant.bind(cache);
export const invalidateByTag = cache.invalidateByTag.bind(cache);
export const invalidateByTags = cache.invalidateByTags.bind(cache);
export const getMetrics = cache.getMetrics.bind(cache);
export const start = cache.start.bind(cache);
export const healthCheck = cache.healthCheck.bind(cache);
