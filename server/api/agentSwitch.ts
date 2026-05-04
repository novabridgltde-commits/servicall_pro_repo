import { getErrorMessage } from "../types/result"
import { Router, type NextFunction, type Request, type Response } from "express";
import { forceHumanAgent, forceAIAgent } from "../services/agentSwitchService";
import { logger } from "../infrastructure/logger";
import { sdk } from "../_core/sdk";
import { apiLimiter } from "../middleware/rateLimit";
import type { AuthenticatedUser } from "../services/authService";

const router = Router();

type AgentSwitchRequest = Request & {
  user?: AuthenticatedUser;
};

type AgentSwitchBody = {
  userId?: number;
  tenantId?: number;
  reason?: string;
  callId?: number;
};

/**
 * Middleware d'authentification pour les routes internes d'agent
 * Seuls les utilisateurs authentifiés avec un rôle suffisant peuvent forcer une bascule
 */
const internalAuth = async (req: AgentSwitchRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = await sdk.authenticateRequest(req);
    if (user.role !== "admin" && user.role !== "manager") {
      res.status(403).json({ error: "Forbidden: Admin or Manager role required" });
      return;
    }

    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Unauthorized" });
  }
};

const getRequestBody = (req: AgentSwitchRequest): AgentSwitchBody => {
  const body = req.body as Partial<AgentSwitchBody> | undefined;
  return {
    userId: body?.userId,
    tenantId: body?.tenantId,
    reason: body?.reason,
    callId: body?.callId,
  };
};

router.use(apiLimiter);
router.use(internalAuth);

router.post("/force-human", async (req: AgentSwitchRequest, res: Response) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { userId, tenantId: bodyTenantId, reason, callId } = getRequestBody(req);
    const triggeredByUserId = user.id;
    const userTenantId = user.tenantId;
    const effectiveTenantId = user.role === "superadmin" ? bodyTenantId : userTenantId;

    if (!userId || !effectiveTenantId) {
      return res.status(400).json({ success: false, error: "userId and tenantId are required" });
    }

    if (bodyTenantId && bodyTenantId !== userTenantId && user.role !== "superadmin") {
      logger.warn("[Security] Cross-tenant attempt blocked in agentSwitch", {
        userId: triggeredByUserId,
        targetTenant: bodyTenantId,
      });
      return res.status(403).json({ error: "Forbidden: Cross-tenant access denied" });
    }

    await forceHumanAgent(userId, effectiveTenantId, triggeredByUserId, reason, callId);

    return res.status(200).json({ success: true, message: "Agent switched to HUMAN" });
  } catch (error: unknown) {
    logger.error("[API AgentSwitch] Failed to force human agent", {
      error: error instanceof Error ? getErrorMessage(error) : String(error),
    });
    return res.status(500).json({ success: false, error: "Internal server error" });
  }
});

router.post("/force-ai", async (req: AgentSwitchRequest, res: Response) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { userId, tenantId: bodyTenantId, reason, callId } = getRequestBody(req);
    const triggeredByUserId = user.id;
    const userTenantId = user.tenantId;
    const effectiveTenantId = user.role === "superadmin" ? bodyTenantId : userTenantId;

    if (!userId || !effectiveTenantId) {
      return res.status(400).json({ success: false, error: "userId and tenantId are required" });
    }

    if (bodyTenantId && bodyTenantId !== userTenantId && user.role !== "superadmin") {
      logger.warn("[Security] Cross-tenant attempt blocked in agentSwitch", {
        userId: triggeredByUserId,
        targetTenant: bodyTenantId,
      });
      return res.status(403).json({ error: "Forbidden: Cross-tenant access denied" });
    }

    await forceAIAgent(userId, effectiveTenantId, triggeredByUserId, reason, callId);

    return res.status(200).json({ success: true, message: "Agent switched to AI" });
  } catch (error: unknown) {
    logger.error("[API AgentSwitch] Failed to force AI agent", {
      error: error instanceof Error ? getErrorMessage(error) : String(error),
    });
    return res.status(500).json({ success: false, error: "Internal server error" });
  }
});

export default router;
