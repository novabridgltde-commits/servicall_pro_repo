import { and, eq, sql } from "drizzle-orm";
import { getDbInstance, tenantUsers, users } from "../db";
import { logger } from "../infrastructure/logger";
import { AppError } from "../../shared/_core/errors";

export interface ResolveUserIdParams {
  tenantId: number;
  explicitUserId?: number;
}

interface SystemUserRecord {
  id: number;
  role: string | null;
  tenantRole: string | null;
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) > 0;
}

async function hasActiveTenantMembership(tenantId: number, userId: number): Promise<boolean> {
  const db = getDbInstance();
  const [membership] = await db
    .select({ id: users.id })
    .from(tenantUsers)
    .innerJoin(users, eq(tenantUsers.userId, users.id))
    .where(
      and(
        eq(tenantUsers.tenantId, tenantId),
        eq(tenantUsers.userId, userId),
        eq(tenantUsers.isActive, true),
        eq(users.isActive, true),
      ),
    )
    .limit(1);

  return Boolean(membership);
}

export async function getSystemUser(tenantId: number): Promise<SystemUserRecord | null> {
  const db = getDbInstance();
  const [systemUser] = await db
    .select({
      id: users.id,
      role: users.role,
      tenantRole: tenantUsers.role,
    })
    .from(tenantUsers)
    .innerJoin(users, eq(tenantUsers.userId, users.id))
    .where(
      and(
        eq(tenantUsers.tenantId, tenantId),
        eq(tenantUsers.isActive, true),
        eq(users.isActive, true),
      ),
    )
    .orderBy(
      sql`CASE WHEN ${users.role} = 'admin' THEN 0 ELSE 1 END`,
      sql`CASE WHEN ${tenantUsers.role} IN ('admin', 'owner') THEN 0 ELSE 1 END`,
      tenantUsers.createdAt,
      users.createdAt,
    )
    .limit(1);

  return systemUser ?? null;
}

export async function resolveUserId(params: ResolveUserIdParams): Promise<number> {
  const { tenantId, explicitUserId } = params;

  if (!isPositiveInteger(tenantId)) {
    throw new AppError('VALIDATION_ERROR', 'resolveUserId requires a valid tenantId', {
      details: { tenantId },
    });
  }

  if (isPositiveInteger(explicitUserId)) {
    const isValidUser = await hasActiveTenantMembership(tenantId, explicitUserId);
    if (isValidUser) {
      return explicitUserId;
    }

    logger.warn('[WorkflowUserResolver] explicit userId is invalid for tenant, fallback to system user', {
      tenantId,
      explicitUserId,
    });
  }

  const systemUser = await getSystemUser(tenantId);

  if (!systemUser) {
    throw new AppError('SYSTEM_USER_NOT_FOUND', `No active system user found for tenant ${tenantId}`, {
      details: { tenantId, explicitUserId },
    });
  }

  return systemUser.id;
}
