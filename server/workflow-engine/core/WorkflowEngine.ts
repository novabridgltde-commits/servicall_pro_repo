import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AppError } from "../../../shared/_core/errors";
import { normalizeEventType } from "../../../shared/eventTypes";
import { withRLS, workflows, tenants, workflowExecutions, type InsertWorkflowExecution } from "../../db";
import { mapDbWorkflowToRuntime, mapExecutionOutput, mapTenantToRuntime } from "../../workflow-engine/mappers/runtimeWorkflow";
import {
  IncomingEventSchema,
  parseIncomingEvent,
  type IncomingEvent,
} from "../../workflow-engine/contracts/incomingEvent";
import type {
  FinalExecutionContext,
  WorkflowExecutionResult,
  WorkflowVariables,
} from "../../workflow-engine/types";
import { Logger } from "../../workflow-engine/utils/Logger";
import { WorkflowExecutor } from "../../workflow-engine/core/WorkflowExecutor";

const RecordSchema = z.record(z.unknown());

export class WorkflowEngine {
  // ✅ BLOC 3 — Executor unique, partagé pour toute la durée de vie de l'engine.
  // Le singleton (WorkflowEngineSingleton) garantit qu'il n'y a qu'UNE seule
  // instance d'engine, donc qu'UN seul executor, donc qu'UN seul cache stable.
  private readonly executor = new WorkflowExecutor();
  private readonly logger = new Logger("WorkflowEngine");

  /**
   * ✅ BLOC 3 — Expose les stats du cache interne pour monitoring/debug.
   * Utilisé par WorkflowEngineSingleton.getStats().
   */
  getCacheStats(): { size: number } {
    return this.executor.getCacheStats();
  }

  /**
   * Point d'entrée unique : valide STRICTEMENT l'event via le schéma
   * canonique avant tout traitement. Aucune validation locale ailleurs.
   */
  async handle(
    event: IncomingEvent | unknown,
  ): Promise<WorkflowExecutionResult<WorkflowVariables> | { status: "no_workflow" }> {
    // ✅ BLOC 0 : validation centralisée — interdiction de toute validation locale
    const validatedEvent: IncomingEvent = parseIncomingEvent(event);

    this.logger.info("Handling event", {
      id: validatedEvent.id,
      type: validatedEvent.type,
      channel: validatedEvent.channel,
    });

    const tenantId = validatedEvent.tenant_id;
    const userId = validatedEvent.metadata.userId;

    return withRLS({ userId, tenantId }, async (tx) => {
      const [tenantRecord] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      if (!tenantRecord) {
        throw new AppError("TENANT_RESOLUTION_FAILED", `Tenant not found: ${tenantId}`, {
          details: { tenantId, eventId: validatedEvent.id },
        });
      }

      const activeWorkflows = await tx
        .select()
        .from(workflows)
        .where(and(eq(workflows.tenantId, tenantId), eq(workflows.isActive, true)));

      // ✅ BLOC 2 — Normalisation STRICTE et CENTRALISÉE.
      //   - throw AppError(INVALID_EVENT_TYPE) si l'event n'est ni canonique ni mappé.
      //   - aucun fallback silencieux.
      const normalizedEventType = normalizeEventType(validatedEvent.type);
      const candidates = activeWorkflows
        .map((workflowRecord) => mapDbWorkflowToRuntime(workflowRecord))
        .filter((workflowRecord) => workflowRecord.triggerType === "event")
        .map((workflowRecord) => ({
          workflow: workflowRecord,
          score: this.scoreWorkflow(workflowRecord.triggerConfig.eventType, normalizedEventType),
        }))
        .filter((candidate) => candidate.score > 0)
        .sort((left, right) => right.score - left.score);

      const selectedWorkflow = candidates[0]?.workflow;
      if (!selectedWorkflow) {
        this.logger.warn("No matching workflow found", { tenantId, eventType: normalizedEventType });
        return { status: "no_workflow" };
      }

      const context: FinalExecutionContext = {
        event: validatedEvent,
        tenant: mapTenantToRuntime(tenantRecord),
        workflow: {
          ...selectedWorkflow,
          trigger: selectedWorkflow.triggerConfig.eventType ?? "manual",
          steps: selectedWorkflow.actions,
        },
        variables: this.normalizeVariables(validatedEvent.data),
        steps_results: {},
      };

      const executionInsert: InsertWorkflowExecution = {
        workflowId: selectedWorkflow.id,
        tenantId,
        status: "pending",
        trigger: normalizedEventType,
        input: mapExecutionOutput({
          workflow_id: selectedWorkflow.id,
          result_status: "SUCCESS",
          variables: this.normalizeVariables(validatedEvent.data),
          steps_results: {},
        }),
        startedAt: new Date(),
      };

      const [executionRow] = await tx
        .insert(workflowExecutions)
        .values(executionInsert)
        .returning({ id: workflowExecutions.id });

      context.executionId = executionRow?.id;

      const result = await this.executor.execute(context);

      if (context.executionId) {
        await tx
          .update(workflowExecutions)
          .set({
            status: result.status === "SUCCESS" ? "completed" : "failed",
            // ✅ BUG #2 FIX CTO : result.workflow_id et result.results maintenant conformes.
            output: mapExecutionOutput({
              workflow_id: result.workflow_id,
              execution_id: context.executionId,
              result_status: result.status,
              variables: this.ensureRecord(result.variables),
              steps_results: this.ensureRecord(result.results),
            }),
            error: result.status === "SUCCESS" ? null : JSON.stringify(result.results ?? {}),
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(workflowExecutions.id, context.executionId));
      }

      return result;
    });
  }

  private scoreWorkflow(workflowEventType: string | undefined, normalizedEventType: string | undefined): number {
    if (!workflowEventType || !normalizedEventType) {
      return -1;
    }
    return workflowEventType === normalizedEventType ? 100 : -1;
  }

  private normalizeVariables(data: Record<string, unknown>): WorkflowVariables {
    return RecordSchema.parse(data) as WorkflowVariables;
  }

  private ensureRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {};
    }
    return RecordSchema.parse(value);
  }
}

// Re-export pour permettre `IncomingEventSchema` aux callers
export { IncomingEventSchema };
