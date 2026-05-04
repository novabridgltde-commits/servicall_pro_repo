import { getErrorMessage } from "../../types/result";
/**
 * Redis State Manager — Centralise tout l'état global critique
 * ✅ FIX Redis (CTO) :
 *  - Lazy via getRedisClient() (peut être null)
 *  - Fallback mémoire propre si Redis désactivé / down
 *  - Aucun side-effect au top-level
 */

import { getRedisClient } from "../../core/redis";
import { logger } from "../logger";

interface MemEntry {
  value: string;
  expiresAt: number; // 0 = no expiry
}

export class RedisStateManager {
  private readonly PREFIX = "servicall:state:";
  // Fallback mémoire (utilisé si Redis est null ou en erreur)
  private readonly memory = new Map<string, MemEntry>();

  /** Accès lazy au client Redis (null = fallback mémoire). */
  private get redis() {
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

  private memSet(key: string, value: string, ttlMs: number): void {
    this.memory.set(key, {
      value,
      expiresAt: ttlMs > 0 ? Date.now() + ttlMs : 0,
    });
  }

  private memDel(key: string): void {
    this.memory.delete(key);
  }

  /**
   * Token Revocation Store
   */
  async addRevokedToken(jti: string, expiresAtSeconds: number): Promise<void> {
    const ttl = expiresAtSeconds - Math.floor(Date.now() / 1000);
    if (ttl <= 0) return;
    const key = `${this.PREFIX}revoked_jwt:${jti}`;
    if (this.redis) {
      try {
        await this.redis.set(key, "1", "EX", ttl);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] addRevokedToken Redis fail, memory fallback", { jti, err: getErrorMessage(err) });
      }
    }
    this.memSet(key, "1", ttl * 1000);
  }

  async isTokenRevoked(jti: string): Promise<boolean> {
    const key = `${this.PREFIX}revoked_jwt:${jti}`;
    if (this.redis) {
      try {
        const val = await this.redis.get(key);
        return val !== null;
      } catch (err: unknown) {
        // Fail-CLOSED : si Redis indisponible, considérer le token comme révoqué.
        // Sécurité > disponibilité pour la révocation JWT.
        logger.error("[RedisStateManager] isTokenRevoked Redis fail → fail-closed (token rejeté)", { jti, err: getErrorMessage(err) });
        return true;
      }
    }
    // Pas de Redis configuré : fallback mémoire
    return this.memGet(key) !== null;
  }

  /**
   * Call Locks (Twilio Duplicate Prevention)
   */
  async addCallLock(phoneNumber: string, durationMs: number = 30000): Promise<void> {
    const key = `${this.PREFIX}call_lock:${phoneNumber}`;
    if (this.redis) {
      try {
        await this.redis.set(key, "1", "PX", durationMs);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] addCallLock Redis fail, memory fallback", { phoneNumber, err: getErrorMessage(err) });
      }
    }
    this.memSet(key, "1", durationMs);
  }

  async hasCallLock(phoneNumber: string): Promise<boolean> {
    const key = `${this.PREFIX}call_lock:${phoneNumber}`;
    if (this.redis) {
      try {
        const val = await this.redis.get(key);
        return val !== null;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] hasCallLock Redis fail, memory fallback", { phoneNumber, err: getErrorMessage(err) });
      }
    }
    return this.memGet(key) !== null;
  }

  /**
   * IP Blocking
   */
  async blockIP(ip: string, durationSeconds: number = 3600): Promise<void> {
    const key = `${this.PREFIX}blocked_ip:${ip}`;
    if (this.redis) {
      try {
        await this.redis.set(key, "1", "EX", durationSeconds);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] blockIP Redis fail, memory fallback", { ip, err: getErrorMessage(err) });
      }
    }
    this.memSet(key, "1", durationSeconds * 1000);
  }

  async isIPBlocked(ip: string): Promise<boolean> {
    const key = `${this.PREFIX}blocked_ip:${ip}`;
    if (this.redis) {
      try {
        const val = await this.redis.get(key);
        return val !== null;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] isIPBlocked Redis fail, memory fallback", { ip, err: getErrorMessage(err) });
      }
    }
    return this.memGet(key) !== null;
  }

  async unblockIP(ip: string): Promise<void> {
    const key = `${this.PREFIX}blocked_ip:${ip}`;
    if (this.redis) {
      try {
        await this.redis.del(key);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] unblockIP Redis fail, memory fallback", { ip, err: getErrorMessage(err) });
      }
    }
    this.memDel(key);
  }

  /**
   * Active Calls Tracking
   */
  async setActiveCall(callId: string, callData: Record<string, any>, ttlSeconds: number = 3600): Promise<void> {
    const key = `${this.PREFIX}active_call:${callId}`;
    const value = JSON.stringify(callData);
    if (this.redis) {
      try {
        await this.redis.set(key, value, "EX", ttlSeconds);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] setActiveCall Redis fail, memory fallback", { callId, err: getErrorMessage(err) });
      }
    }
    this.memSet(key, value, ttlSeconds * 1000);
  }

  async getActiveCall(callId: string): Promise<Record<string, any> | null> {
    const key = `${this.PREFIX}active_call:${callId}`;
    let val: string | null = null;
    if (this.redis) {
      try {
        val = await this.redis.get(key);
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] getActiveCall Redis fail, memory fallback", { callId, err: getErrorMessage(err) });
      }
    }
    if (val === null) val = this.memGet(key);
    if (!val) return null;
    try {
      return JSON.parse(val);
    } catch {
      return null;
    }
  }

  async deleteActiveCall(callId: string): Promise<void> {
    const key = `${this.PREFIX}active_call:${callId}`;
    if (this.redis) {
      try {
        await this.redis.del(key);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] deleteActiveCall Redis fail, memory fallback", { callId, err: getErrorMessage(err) });
      }
    }
    this.memDel(key);
  }

  /**
   * Generic key-value store (used for pendingConfirmations, etc.)
   */
  async get(key: string): Promise<string | null> {
    const fullKey = `${this.PREFIX}${key}`;
    if (this.redis) {
      try {
        const val = await this.redis.get(fullKey);
        if (val !== null) return val;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] get Redis fail, memory fallback", { key, err: getErrorMessage(err) });
      }
    }
    return this.memGet(fullKey);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const fullKey = `${this.PREFIX}${key}`;
    if (this.redis) {
      try {
        await this.redis.set(fullKey, value, "EX", ttlSeconds);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] set Redis fail, memory fallback", { key, err: getErrorMessage(err) });
      }
    }
    this.memSet(fullKey, value, ttlSeconds * 1000);
  }

  async delete(key: string): Promise<void> {
    const fullKey = `${this.PREFIX}${key}`;
    if (this.redis) {
      try {
        await this.redis.del(fullKey);
        return;
      } catch (err: unknown) {
        logger.warn("[RedisStateManager] delete Redis fail, memory fallback", { key, err: getErrorMessage(err) });
      }
    }
    this.memDel(fullKey);
  }
}

// ✅ Singleton lazy (instance simple, sans side-effect Redis au top-level).
export const redisStateManager = new RedisStateManager();
