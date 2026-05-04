/**
 * =====================================================================
 * runtimeWorkflow.ts — SERVICALL V8
 * BLOC 2 — ALIGNEMENT TOTAL DES EVENT TYPES
 * =====================================================================
 *
 * RÈGLE :
 *   - Plus AUCUNE normalisation locale.
 *   - On DÉLÈGUE à `shared/eventTypes.normalizeEventType` (source unique).
 *   - On RE-EXPORTE pour la compat des imports existants.
 * =====================================================================
 */

import {
  normalizeEventType as canonicalNormalizeEventType,
  tryNormalizeEventType,
  type EventType,
} from "../../../shared/eventTypes";
import { AppError } from "../../../shared/_core/errors";
import { JsonValueSchema, parseWorkflowSteps, type JsonValue, type WorkflowStepDefinition } from "../../../shared/workflow/contracts";
import { z } from "zod";
import type { Tenant, Workflow as DbWorkflow } from "../types";

const RuntimeTriggerSchema = z.object({
  eventType: z.string().optional(),
  channel: z.string().optional(),
  sourcePattern: z.string().optional(),
  trigger: z.string().optional(),
  agentType: z.enum(["AI", "HUMAN", "BOTH"]).optional(),
  conditions: z.record(JsonValueSchema).optional(),
});

export interface RuntimeWorkflow {
  id: number;
  tenantId: number;
  name: string;
  description: string | null;
  isActive: boolean;
  triggerType: "event" | "manual" | "scheduled";
  triggerConfig: z.infer<typeof RuntimeTriggerSchema>;
  actions: WorkflowStepDefinition[];
}

export interface RuntimeTenant extends Tenant {
  phoneNumber?: string | null;
}

/**
 * ⚠️ BLOC 2 — Wrapper de COMPATIBILITÉ uniquement.
 *
 * Pour le pipeline d'exécution, utiliser DIRECTEMENT
 *   `import { normalizeEventType } from "shared/eventTypes"`
 * qui throw sur event inconnu.
 *
 * Ici on offre une variante non-throwing utilisée UNIQUEMENT pour
 * réhydrater des workflows persistés en DB (qui peuvent contenir des
 * triggers legacy "snake_case"). Si l'event est inconnu, on retourne
 * `undefined` plutôt que de crasher la lecture du workflow — la
 * détection stricte se fera au moment du runtime via
 * `canonicalNormalizeEventType` côté WorkflowEngine.
 */
export function normalizeEventType(rawEventType: string | undefined): EventType | undefined {
  return tryNormalizeEventType(rawEventType);
}

// Réexport explicite de la version stricte pour les call sites runtime.
export { canonicalNormalizeEventType };

export function mapDbWorkflowToRuntime(workflow: DbWorkflow): RuntimeWorkflow {
  const triggerConfigInput = workflow.triggerConfig ?? {};
  const parsedTriggerConfig = RuntimeTriggerSchema.safeParse(triggerConfigInput);

  if (!parsedTriggerConfig.success) {
    throw AppError.fromUnknown(
      "INVALID_WORKFLOW_DEFINITION",
      `Workflow ${workflow.id} has invalid trigger configuration`,
      parsedTriggerConfig.error,
      { workflowId: workflow.id },
    );
  }

  // Pour la lecture DB on tolère un trigger legacy : on tente la
  // normalisation, et si la valeur est inconnue on conserve `undefined`
  // (le workflow ne sera tout simplement pas matché côté engine).
  const normalizedEventType = normalizeEventType(
    typeof workflow.trigger === "string"
      ? workflow.trigger
      : parsedTriggerConfig.data.eventType,
  );

  return {
    id: workflow.id,
    tenantId: workflow.tenantId,
    name: workflow.name,
    description: workflow.description ?? null,
    isActive: workflow.isActive ?? false,
    triggerType: normalizedEventType ? "event" : "manual",
    triggerConfig: {
      ...parsedTriggerConfig.data,
      eventType: normalizedEventType,
    },
    actions: parseWorkflowSteps(workflow.steps, `workflow:${workflow.id}`).steps`),
  };
}

export function mapTenantToRuntime(tenant: Tenant): RuntimeTenant {
  return {
    ...tenant,
    phoneNumber:
      typeof tenant.phoneNumber === "string" || tenant.phoneNumber === null
        ? tenant.phoneNumber
        : null,
  };
}

export interface ExecutionAuditLog {
  workflow_id: number;
  execution_id?: number;
  result_status: "SUCCESS" | "FAILED" | "PARTIAL" | "FAILED_INVALID_DEFINITION";
  variables: Record<string, unknown>;
  steps_results: Record<string, unknown>;
}

export function mapExecutionOutput(input: ExecutionAuditLog): JsonValue {
  return JsonValueSchema.parse(input);
}
