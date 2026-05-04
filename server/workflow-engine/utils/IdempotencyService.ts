import { getErrorMessage } from "../../types/result"
import { createHash } from "crypto";
/**
 * IDEMPOTENCY SERVICE — PRODUCTION-READY
 * ✅ CORRECTION CRITIQUE:
 * - Fail-closed sur opérations critiques (webhooks, paiements)
 * - Pas de doublon silencieux en cas de panne
 * - Redis + DB pour garantir l'idempotence
 * - Hash SHA-256 pour éviter les collisions sur grands volumes
 * - Rollback Redis si l'insertion DB échoue
 */

import { getRedisClient } from "../../infrastructure/redis/redis.client";
import { Logger } from "./Logger";
import { getDbInstance } from "../../db";
import { processedEvents } from "../../../drizzle/schema";
import { and, eq } from "drizzle-orm";

export class IdempotencyService {
  private static logger = new Logger('IdempotencyService');
  private static TTL = 86400; // 24 hours

  /**
   * Checks if a key exists and sets it if not.
   * Returns true if the operation is allowed (first time), false otherwise.
   * Uses Redis for fast check and DB for persistence.
   * 
   * ✅ CORRECTION CRITIQUE: Fail-closed sur opérations critiques
   * - Si Redis/DB indisponible sur une opération critique: lever une erreur
   * - Jamais permettre un doublon par défaut
   * ✅ FIX N2: Rollback Redis si INSERT DB échoue (évite perte silencieuse)
   */
  static async checkAndSet(key: string, context: string, isCritical: boolean = true): Promise<boolean> {
    const fullKey = `idempotency:${context}:${key}`;
    let redisMarked = false;

    try {
      // 1. Check Redis first (Fast path)
      // ✅ ISSUE #18 FIX CTO : getRedisClient() est synchrone mais peut retourner un client
      // en état de reconnexion. On enveloppe dans un try/catch séparé pour distinguer
      // "clé déjà présente" (doublon légitime) de "Redis unavailable" (erreur infra).
      const client = getRedisClient();
      if (!client) {
        if (isCritical) throw new Error("IdempotencyService: Redis unavailable — refusing critical operation");
        this.logger.warn("IdempotencyService: Redis unavailable — allowing non-critical operation", { key, context });
        return true; // fail-open seulement pour non-critique
      }
      const redisResult = await client.set(fullKey, 'processed', 'EX', this.TTL, 'NX');

      if (!redisResult) {
        this.logger.warn('Duplicate operation detected (Redis)', { key, context });
        return false;
      }
      redisMarked = true;

      // 2. Check DB (Persistence path)
      const db = getDbInstance();
      const [existing] = await db.select()
        .from(processedEvents)
        .where(and(
          eq(processedEvents.source, context),
          eq(processedEvents.eventId, key)
        ))
        .limit(1);

      if (existing) {
        this.logger.warn('Duplicate operation detected (DB)', { key, context });
        // Redis avait raté la détection — pas de rollback nécessaire, dupliquer la clé Redis est OK
        return false;
      }

      // 3. Store in DB — si échec, rollback Redis pour permettre le re-traitement
      try {
        await db.insert(processedEvents).values({
          source: context,
          eventId: key,
          processedAt: new Date()
        });
      } catch (dbError: unknown) {
        // ✅ FIX N2: Rollback Redis pour ne pas perdre l'événement définitivement
        try {
          await getRedisClient().del(fullKey);
          this.logger.warn('IdempotencyService: DB insert failed, Redis key rolled back', { key, context });
        } catch (redisDelError: unknown) {
          this.logger.error('IdempotencyService: Redis rollback also failed — event may be lost', {
            key, context, dbError, redisDelError
          });
        }
        throw dbError;
      }

      return true;
    } catch (error: unknown) {
      // ✅ CORRECTION CRITIQUE: Fail-closed sur opérations critiques
      this.logger.error('Idempotency check failed', { error, key, context, isCritical });
      
      if (isCritical) {
        // Sur opérations critiques (webhooks, paiements): rejeter plutôt que permettre un doublon
        throw new Error(`Idempotency check failed for critical operation: ${context}/${key}). Error: ${getErrorMessage(error)}`);
      } else {
        // Sur opérations non-critiques: logger et permettre (mais c'est rare)
        this.logger.warn('Idempotency check failed on non-critical operation, allowing to proceed', { key });
        return true;
      }
    }
  }

  /**
   * Generates an idempotency key from a payload
   * ✅ FIX N2: SHA-256 au lieu d'un hash djb2 32-bit (évite les collisions sur grands volumes)
   */
  static generateKey(payload: Record<string, unknown>): string {
    const str = JSON.stringify(payload);
    return createHash('sha256').update(str).digest('hex').slice(0, 32);
  }
}
