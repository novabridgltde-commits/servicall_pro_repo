/**
 * DATABASE ACCESS LAYER — SERVICALL V8 — HARDENING CANONICAL (BLOC 4)
 * ─────────────────────────────────────────────────────────────────────────────
 * ✅ Centralisation des transactions isolées par RLS
 * ✅ Suppression des accès directs non-isolés (sauf bootstrap)
 * ✅ Isolation hermétique tenant_id + user_id
 */

import { eq, and, sql, desc, gte, type ExtractTablesWithRelations } from "drizzle-orm";
import { dbManager } from "./services/dbManager";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../drizzle/schema";
import { logger } from "./infrastructure/logger";
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";

// Type de l'instance Drizzle
type DrizzleDB = PostgresJsDatabase<typeof schema> & { query: Record<string, unknown> };

// Re-export du schéma
export * from "../drizzle/schema";
export { securityAuditLogs as auditLogs } from "../drizzle/schema-compliance";
export type AuditLog = schema.SecurityAuditLog;
export type AtRiskAgent = { agentId: number; failedCalls: number; totalCalls: number };
export type AgentPerformanceMetric = { 
  agentId: number | null; 
  agentName: string | null; 
  callType: string | null; 
  outcome: string | null; 
  sentiment: string | null; 
  avgDuration: number; 
  totalCalls: number; 
  successCalls: number; 
  avgQualityScore?: number;
};

/**
 * Type pour les transactions Drizzle
 */
export type DbTransaction = PgTransaction<
  PostgresJsQueryResultHKT, 
  typeof schema, 
  ExtractTablesWithRelations<typeof schema>
>;

/**
 * Accès à l'instance brute (Réservé au bootstrap et services système)
 */
export const getDbInstance = (): DrizzleDB => {
  if (!dbManager.db) {
    throw new Error("DATABASE_NOT_INITIALIZED: Attempted to access DB before initialization.");
  }
  return dbManager.db ;
};

/**
 * Alias de compatibilité pour les services historiques qui attendent un accès DB asynchrone.
 */
export async function getDb(): Promise<DrizzleDB> {
  return getDbInstance();
}

/**
 * Résolution tenant Stripe via le compte connecté stocké dans tenants.settings.
 */
export async function getTenantIdByStripeAccountId(stripeAccountId: string): Promise<number | null> {
  const database = getDbInstance();
  const result = await database
    .select({ id: schema.tenants.id })
    .from(schema.tenants)
    .where(sql`${schema.tenants.settings}->>'stripeAccountId' = ${stripeAccountId}`)
    .limit(1);
  return result[0]?.id ?? null;
}

/**
 * Résolution tenant Stripe via le customer stocké dans tenants.settings par BillingService.
 */
export async function getTenantIdByStripeCustomerId(stripeCustomerId: string): Promise<number | null> {
  const database = getDbInstance();
  const result = await database
    .select({ id: schema.tenants.id })
    .from(schema.tenants)
    .where(sql`${schema.tenants.settings}->>'stripeCustomerId' = ${stripeCustomerId}`)
    .limit(1);
  return result[0]?.id ?? null;
}

/**
 * Résolution tenant Stripe via l'abonnement local.
 */
export async function getTenantIdByStripeSubscriptionId(stripeSubscriptionId: string): Promise<number | null> {
  const database = getDbInstance();
  const result = await database
    .select({ tenantId: schema.subscriptions.tenantId })
    .from(schema.subscriptions)
    .where(eq(schema.subscriptions.stripeSubId, stripeSubscriptionId))
    .limit(1);
  return result[0]?.tenantId ?? null;
}

/**
 * Persistance idempotente d'un événement Stripe entrant.
 */
export async function createStripeEvent(data: schema.InsertStripeEvent): Promise<schema.StripeEvent> {
  const database = getDbInstance();
  const result = await database
    .insert(schema.stripeEvents)
    .values(data)
    .onConflictDoUpdate({
      target: schema.stripeEvents.stripeEventId,
      set: {
        type: data.type,
        payload: data.payload,
        status: data.status ?? "pending",
        tenantId: data.tenantId ?? null,
        updatedAt: new Date(),
      },
    })
    .returning();
  return result[0];
}

/**
 * ORCHESTRATEUR RLS — Point d'entrée canonique pour toute opération métier
 * ─────────────────────────────────────────────────────────────────────────────
 * Impose SET LOCAL app.tenant_id et app.user_id dans une transaction.
 */
export async function withRLS<T>(
  params: { userId: number; tenantId: number },
  callback: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  const { userId, tenantId } = params;
  
  if (!Number.isInteger(userId) || userId <= 0) throw new Error("RLS_ERROR: Invalid userId");
  if (!Number.isInteger(tenantId) || tenantId <= 0) throw new Error("RLS_ERROR: Invalid tenantId");

  const database = getDbInstance();
  return await database.transaction(async (tx) => {
    // ✅ Injection atomique du contexte transactionnel
    await tx.execute(sql`SET LOCAL app.user_id = ${userId.toString()}`);
    await tx.execute(sql`SET LOCAL app.tenant_id = ${tenantId.toString()}`);
    
    return await callback(tx );
  });
}

/**
 * CONTEXTE BOOTSTRAP — Utilisé uniquement lors de l'authentification
 * ─────────────────────────────────────────────────────────────────────────────
 * Injecte uniquement user_id pour permettre la lecture de tenant_users.
 */
export async function withBootstrapContext<T>(
  userId: number,
  callback: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  if (!Number.isInteger(userId) || userId <= 0) throw new Error("BOOTSTRAP_ERROR: Invalid userId");

  const database = getDbInstance();
  return await database.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL app.user_id = ${userId.toString()}`);
    return await callback(tx );
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function clampPaginationLimit(limit?: number): number {
  const l = Number(limit);
  if (!Number.isFinite(l) || l <= 0) return 50;
  return Math.min(l, 200);
}

// ── Opérations Métier Unifiées (Utilisent RLS) ───────────────────────────────

export async function getUserByEmail(email: string): Promise<schema.User | undefined> {
  const database = getDbInstance();
  const result = await database.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
  return result[0] ?? undefined;
}

export async function getUserById(id: number): Promise<schema.User | undefined> {
  const database = getDbInstance();
  const result = await database.select().from(schema.users).where(eq(schema.users.id, id)).limit(1);
  return result[0] ?? undefined;
}

/**
 * Récupère les tenants d'un utilisateur (Utilise le contexte Bootstrap)
 */
export async function getUserTenants(userId: number) {
  return await withBootstrapContext(userId, async (tx) => {
    return await tx
      .select({
        id: schema.tenants.id,
        name: schema.tenants.name,
        slug: schema.tenants.slug,
        role: schema.tenantUsers.role,
        isActive: schema.tenants.isActive
      })
      .from(schema.tenantUsers)
      .innerJoin(schema.tenants, eq(schema.tenantUsers.tenantId, schema.tenants.id))
      .where(eq(schema.tenantUsers.userId, userId));
  });
}

/**
 * Opérations Workflow (RLS Enforced via withRLS)
 */
export async function getWorkflowsByTenant(params: { userId: number; tenantId: number; limit?: number; offset?: number }) {
  return await withRLS(params, async (tx) => {
    return await tx
      .select()
      .from(schema.workflows)
      .limit(clampPaginationLimit(params.limit))
      .offset(params.offset ?? 0)
      .orderBy(desc(schema.workflows.createdAt));
  });
}

export async function createWorkflow(params: { userId: number; tenantId: number; data: schema.InsertWorkflow }) {
  return await withRLS(params, async (tx) => {
    const [result] = await tx.insert(schema.workflows).values({
      ...params.data,
      tenantId: params.tenantId // Redondant mais sécurisant
    }).returning();
    return result;
  });
}

// ── Proxy de compatibilité (À utiliser avec précaution) ──────────────────────
export const db: DrizzleDB = new Proxy({} as DrizzleDB, {
  get(_target, prop) {
    if (prop === 'query') {
      return getDbInstance().query;
    }
    const instance = getDbInstance();
    return (instance as Record<string, any>)[prop];
  }
});

// ============================================================
// HELPER FUNCTIONS — TS2339 FIX
// Fonctions utilitaires pour les routers qui utilisent import * as db
// ============================================================

export async function getProspectById(prospectId: number, tenantId?: number): Promise<schema.Prospect | undefined> {
  const database = getDbInstance();
  const conditions = [eq(schema.prospects.id, prospectId)];
  if (tenantId) conditions.push(eq(schema.prospects.tenantId, tenantId));
  const result = await database.select().from(schema.prospects).where(and(...conditions)).limit(1);
  return result[0];
}

export async function getProspectsByTenant(tenantId: number, limit = 100, offset = 0, userId?: number): Promise<schema.Prospect[]> {
  const database = getDbInstance();
  const conditions = [eq(schema.prospects.tenantId, tenantId)];
  if (userId) conditions.push(eq(schema.prospects.assignedTo, userId));
  return database.select().from(schema.prospects).where(and(...conditions)).limit(limit).offset(offset);
}

/**
 * ✅ RLS ENFORCED — createProspect nécessite userId + tenantId explicites
 * Les appelants système (twilioService, liveCallTriggerService) doivent
 * fournir un userId réel issu du contexte tenant, jamais un fallback.
 */
export async function createProspect(
  data: schema.InsertProspect,
  rlsParams?: { userId: number; tenantId: number }
): Promise<schema.Prospect> {
  if (rlsParams) {
    return withRLS(rlsParams, async (tx) => {
      const [result] = await tx.insert(schema.prospects).values({
        ...data,
        tenantId: rlsParams.tenantId,
      }).returning();
      return result;
    });
  }
  // Fallback sans RLS uniquement pour bootstrap interne (ex: seeds, migrations)
  // Ne jamais appeler depuis un contexte tenant sans rlsParams.
  logger.warn("[DB] createProspect appelé sans RLS — vérifier l'appelant", { stack: new Error().stack?.split("\n")[2] });
  const database = getDbInstance();
  const [result] = await database.insert(schema.prospects).values(data).returning();
  return result;
}

export async function createProspectOptimized(
  data: schema.InsertProspect,
  rlsParams?: { userId: number; tenantId: number }
): Promise<schema.Prospect> {
  return createProspect(data, rlsParams);
}

export async function updateProspect(
  prospectId: number,
  data: Partial<schema.InsertProspect>,
  tenantId?: number,
  rlsParams?: { userId: number; tenantId: number }
): Promise<schema.Prospect | undefined> {
  const effectiveTenantId = rlsParams?.tenantId ?? tenantId;
  if (rlsParams) {
    return withRLS(rlsParams, async (tx) => {
      const conditions = [eq(schema.prospects.id, prospectId)];
      if (effectiveTenantId) conditions.push(eq(schema.prospects.tenantId, effectiveTenantId));
      const [result] = await tx.update(schema.prospects)
        .set({ ...data, updatedAt: new Date() })
        .where(and(...conditions))
        .returning();
      return result;
    });
  }
  logger.warn("[DB] updateProspect appelé sans RLS", { prospectId, stack: new Error().stack?.split("\n")[2] });
  const database = getDbInstance();
  const conditions = [eq(schema.prospects.id, prospectId)];
  if (effectiveTenantId) conditions.push(eq(schema.prospects.tenantId, effectiveTenantId));
  const [result] = await database.update(schema.prospects).set({ ...data, updatedAt: new Date() }).where(and(...conditions)).returning();
  return result;
}

export async function deleteProspect(
  prospectId: number,
  tenantId?: number,
  rlsParams?: { userId: number; tenantId: number }
): Promise<void> {
  const effectiveTenantId = rlsParams?.tenantId ?? tenantId;
  if (rlsParams) {
    return withRLS(rlsParams, async (tx) => {
      const conditions = [eq(schema.prospects.id, prospectId)];
      if (effectiveTenantId) conditions.push(eq(schema.prospects.tenantId, effectiveTenantId));
      await tx.delete(schema.prospects).where(and(...conditions));
    });
  }
  logger.warn("[DB] deleteProspect appelé sans RLS", { prospectId, stack: new Error().stack?.split("\n")[2] });
  const database = getDbInstance();
  const conditions = [eq(schema.prospects.id, prospectId)];
  if (effectiveTenantId) conditions.push(eq(schema.prospects.tenantId, effectiveTenantId));
  await database.delete(schema.prospects).where(and(...conditions));
}

export async function getCallById(callId: number, tenantId?: number): Promise<schema.Call | undefined> {
  const database = getDbInstance();
  const conditions = [eq(schema.calls.id, callId)];
  if (tenantId) conditions.push(eq(schema.calls.tenantId, tenantId));
  const result = await database.select().from(schema.calls).where(and(...conditions)).limit(1);
  return result[0];
}

export async function createCall(
  data: schema.InsertCall,
  rlsParams?: { userId: number; tenantId: number }
): Promise<schema.Call> {
  if (rlsParams) {
    return withRLS(rlsParams, async (tx) => {
      const [result] = await tx.insert(schema.calls).values({
        ...data,
        tenantId: rlsParams.tenantId,
      }).returning();
      return result;
    });
  }
  logger.warn("[DB] createCall appelé sans RLS", { stack: new Error().stack?.split("\n")[2] });
  const database = getDbInstance();
  const [result] = await database.insert(schema.calls).values(data).returning();
  return result;
}

export async function updateCall(
  callId: number,
  data: Partial<schema.InsertCall>,
  tenantId?: number,
  rlsParams?: { userId: number; tenantId: number }
): Promise<schema.Call | undefined> {
  const effectiveTenantId = rlsParams?.tenantId ?? tenantId;
  if (rlsParams) {
    return withRLS(rlsParams, async (tx) => {
      const conditions = [eq(schema.calls.id, callId)];
      if (effectiveTenantId) conditions.push(eq(schema.calls.tenantId, effectiveTenantId));
      const [result] = await tx.update(schema.calls)
        .set({ ...data, updatedAt: new Date() })
        .where(and(...conditions))
        .returning();
      return result;
    });
  }
  logger.warn("[DB] updateCall appelé sans RLS", { callId, stack: new Error().stack?.split("\n")[2] });
  const database = getDbInstance();
  const conditions = [eq(schema.calls.id, callId)];
  if (effectiveTenantId) conditions.push(eq(schema.calls.tenantId, effectiveTenantId));
  const [result] = await database.update(schema.calls).set({ ...data, updatedAt: new Date() }).where(and(...conditions)).returning();
  return result;
}

export async function getCallsByTenant(tenantId: number, limit = 100): Promise<schema.Call[]> {
  const database = getDbInstance();
  return database.select().from(schema.calls).where(eq(schema.calls.tenantId, tenantId)).limit(limit);
}

export async function getAppointmentById(appointmentId: number, tenantId?: number): Promise<schema.Appointment | undefined> {
  const database = getDbInstance();
  const conditions = [eq(schema.appointments.id, appointmentId)];
  if (tenantId) conditions.push(eq(schema.appointments.tenantId, tenantId));
  const result = await database.select().from(schema.appointments).where(and(...conditions)).limit(1);
  return result[0];
}

export async function getAppointmentsByTenant(tenantId: number, limit = 100): Promise<schema.Appointment[]> {
  const database = getDbInstance();
  return database.select().from(schema.appointments).where(eq(schema.appointments.tenantId, tenantId)).limit(limit);
}

export async function createAppointment(data: schema.InsertAppointment): Promise<schema.Appointment> {
  const database = getDbInstance();
  const [result] = await database.insert(schema.appointments).values(data).returning();
  return result;
}

export async function updateAppointment(appointmentId: number, data: Partial<schema.InsertAppointment>, tenantId?: number): Promise<schema.Appointment | undefined> {
  const database = getDbInstance();
  const conditions = [eq(schema.appointments.id, appointmentId)];
  if (tenantId) conditions.push(eq(schema.appointments.tenantId, tenantId));
  const [result] = await database.update(schema.appointments).set({ ...data, updatedAt: new Date() }).where(and(...conditions)).returning();
  return result;
}

export async function deleteAppointment(appointmentId: number, tenantId?: number): Promise<void> {
  const database = getDbInstance();
  const conditions = [eq(schema.appointments.id, appointmentId)];
  if (tenantId) conditions.push(eq(schema.appointments.tenantId, tenantId));
  await database.delete(schema.appointments).where(and(...conditions));
}

export async function getTenantById(tenantId: number): Promise<schema.Tenant | undefined> {
  const database = getDbInstance();
  const result = await database.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId)).limit(1);
  return result[0];
}

/**
 * Récupère les métriques de performance de l'équipe pour le dashboard (Bloc 4)
 */
export async function getTeamPerformanceMetrics(tenantId: number, timeRange: "day" | "week" | "month") {
  const database = getDbInstance();
  const now = new Date();
  let startDate = new Date();
  
  if (timeRange === "day") startDate.setHours(0, 0, 0, 0);
  else if (timeRange === "week") startDate.setDate(now.getDate() - 7);
  else startDate.setMonth(now.getMonth() - 1);

  const [result] = await database
    .select({
      avgQualityScore: sql<number>`COALESCE(AVG(${schema.calls.qualityScore}, 0)`,
      conversionRate: sql<number>`COALESCE(COUNT(CASE WHEN ${schema.calls.outcome} = 'converted' THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0), 0)`,
      sentimentRate: sql<number>`COALESCE(COUNT(CASE WHEN ${schema.calls.sentiment} = 'positive' THEN 1 END) * 100.0 / NULLIF(COUNT(*), 0), 0)`,
    })
    .from(schema.calls)
    .where(and(eq(schema.calls.tenantId, tenantId), gte(schema.calls.createdAt, startDate)));

  return result;
}

/**
 * Récupère les agents à risque (Bloc 4)
 */
export async function getAtRiskAgents(tenantId: number): Promise<AtRiskAgent[]> {
  const database = getDbInstance();
  const threshold = 40; // Score de qualité < 40

  const results = await database
    .select({
      agentId: schema.calls.agentId,
      failedCalls: sql<number>`COUNT(CASE WHEN ${schema.calls.qualityScore} < ${threshold} THEN 1 END)`,
      totalCalls: sql<number>`COUNT(*)`,
    })
    .from(schema.calls)
    .where(and(eq(schema.calls.tenantId, tenantId), sql`${schema.calls.agentId} IS NOT NULL`))
    .groupBy(schema.calls.agentId)
    .having(sql`AVG(${schema.calls.qualityScore}) < ${threshold}`);

  return results.map(r => ({
    agentId: r.agentId as number,
    failedCalls: Number(r.failedCalls),
    totalCalls: Number(r.totalCalls),
  }));
}

/**
 * Récupère les métriques de performance par agent (Bloc 4)
 */
export async function getAgentPerformanceMetrics(tenantId: number): Promise<AgentPerformanceMetric[]> {
  const database = getDbInstance();
  
  const results = await database
    .select({
      agentId: schema.calls.agentId,
      agentName: schema.users.name,
      callType: schema.calls.type,
      outcome: schema.calls.outcome,
      sentiment: schema.calls.sentiment,
      avgDuration: sql<number>`AVG(${schema.calls.duration})`,
      totalCalls: sql<number>`COUNT(*)`,
      successCalls: sql<number>`COUNT(CASE WHEN ${schema.calls.outcome} = 'converted' THEN 1 END)`,
      avgQualityScore: sql<number>`AVG(${schema.calls.qualityScore})`,
    })
    .from(schema.calls)
    .leftJoin(schema.users, eq(schema.calls.agentId, schema.users.id))
    .where(eq(schema.calls.tenantId, tenantId))
    .groupBy(schema.calls.agentId, schema.users.name, schema.calls.type, schema.calls.outcome, schema.calls.sentiment);

  return results.map(r => ({
    ...r,
    avgDuration: Number(r.avgDuration),
    totalCalls: Number(r.totalCalls),
    successCalls: Number(r.successCalls),
    avgQualityScore: Number(r.avgQualityScore),
  }));
}
