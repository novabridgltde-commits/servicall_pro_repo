/**
 * Health Router — V10 HARDENING
 * Format :
 * GET /api/trpc/health.check → { status, timestamp, services: { db, redis, queues, circuit } }
 */
import { router } from "../_core/trpc";
import { publicProcedure } from "../procedures";
import { logger } from "../infrastructure/logger";
import { isRedisEnabled } from "../_core/env";
import { getCircuitState } from "../core/redisCircuit";

export const healthRouter = router({
  check: publicProcedure.query(async ({ ctx }) => {
    const checks: Record<string, string> = {};

    // ── DB check ──
    try {
      const { db } = await import("../db");
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`SELECT 1`);
      checks.db = "ok";
    } catch (e: unknown) {
      logger.warn("[Health] DB check failed", { error: e });
      checks.db = "error";
    }

    // ── Redis check (optionnel) ──
    if (!isRedisEnabled) {
      checks.redis = "disabled";
      checks.queues = "disabled";
    } else {
      try {
        const { getRedisClient } = await import("../infrastructure/redis/redis.client");
        const client = getRedisClient();
        if (!client) {
          checks.redis = "disabled";
        } else {
          await client.ping();
          checks.redis = "up";
        }
      } catch (_e) {
        checks.redis = "down";
      }
      checks.queues = checks.redis === "up" ? "active" : "disabled";
    }

    // ── Circuit breaker state ──
    const circuit = getCircuitState();
    checks.circuit = circuit.state;

    const allOk = checks.db === "ok" && (checks.redis === "up" || checks.redis === "disabled");
    return {
      status: allOk ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      services: checks,
      circuit,
    };
  }),
});
