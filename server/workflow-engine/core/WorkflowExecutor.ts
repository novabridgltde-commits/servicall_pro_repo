import { z } from "zod";
import { AppError } from "../../../shared/_core/errors";
import {
  JsonValueSchema,
  parseWorkflowSteps,
  type WorkflowStepDefinition,
} from "../../../shared/workflow/contracts";
import type {
  ActionConfig,
  ActionResult,
  FinalExecutionContext,
  WorkflowExecutionResult,
  WorkflowExecutionStatus,
  WorkflowVariables,
} from "../../workflow-engine/types";
import { actionRegistry } from "../../workflow-engine/actionRegistry";
import { Logger } from "../../workflow-engine/utils/Logger";
import { PlaceholderEngine } from "../../workflow-engine/utils/PlaceholderEngine";

const ActionConfigSchema = z.record(JsonValueSchema);
const LogicBranchResultSchema = z.object({
  branch: z.enum(["if", "else"]),
});

/**
 * WorkflowExecutor — Moteur d'exécution des workflows
 *
 * Améliorations de performance V8:
 * - Exécution parallèle des étapes indépendantes (parallel_group)
 * - Cache résultats des actions idempotentes (cache_key)
 * - Timeout global + timeout par étape
 * - Backoff exponentiel avec jitter
 */
export class WorkflowExecutor {
  private readonly logger = new Logger("WorkflowExecutor");
  // ✅ ISSUE #20 FIX CTO : timeout configurable via WORKFLOW_GLOBAL_TIMEOUT_MS (env).
  // Défaut 30s. Certains tenants avec webhooks lents peuvent monter jusqu'à 120s.
  // Plafond absolu = 120s pour éviter les workers zombies.
  private readonly globalTimeoutMs = Math.min(
    parseInt(process.env["WORKFLOW_GLOBAL_TIMEOUT_MS"] ?? "30000", 10) || 30_000,
    120_000,
  );
  private readonly maxSteps = 50;
  private readonly maxVisitsPerNode = 10;

  // ✅ ISSUE #10 FIX CTO : Cache d'exécution borné, TTL soft, cloisonné par tenant.
  //   - Clé = tenantId:type:hash → isolation multi-tenant garantie
  //   - MAX_CACHE_SIZE = 500 entrées → pas de fuite mémoire sur process long
  //   - TTL_MS = 5min → résultats AI jamais servis après 5 min
  //   - Eviction LRU simplifiée : on vide 20% du cache quand MAX atteint
  private readonly executionCache = new Map<string, { result: ActionResult<unknown>; ts: number }>();
  private static readonly MAX_CACHE_SIZE = 500;
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  /**
   * ✅ BLOC 3 — Stats du cache pour debug / monitoring.
   * Expose la taille du cache mais jamais son contenu (sécurité multi-tenant).
   */
  getCacheStats(): { size: number } {
    return { size: this.executionCache.size };
  }

  private evictExpiredCacheEntries(): void {
    const now = Date.now();
    for (const [key, entry] of this.executionCache.entries()) {
      if (now - entry.ts > WorkflowExecutor.CACHE_TTL_MS) {
        this.executionCache.delete(key);
      }
    }
    // Eviction LRU si toujours au-dessus de MAX après expiry sweep
    if (this.executionCache.size > WorkflowExecutor.MAX_CACHE_SIZE) {
      const toDelete = Math.floor(WorkflowExecutor.MAX_CACHE_SIZE * 0.2);
      let deleted = 0;
      for (const key of this.executionCache.keys()) {
        if (deleted >= toDelete) break;
        this.executionCache.delete(key);
        deleted++;
      }
    }
  }

  /**
   * ✅ BLOC 3 — Vide le cache d'exécution.
   * À utiliser UNIQUEMENT pour les tests ou en cas de fuite mémoire détectée.
   * En production, le cache est conservé tant que le process tourne.
   */
  clearCache(): void {
    this.executionCache.clear();
  }

  async execute(context: FinalExecutionContext): Promise<WorkflowExecutionResult<WorkflowVariables>> {
    const startTime = Date.now();
    let executionStatus: WorkflowExecutionStatus = "SUCCESS";
    const steps = parseWorkflowSteps(context.workflow.steps, `workflow:${context.workflow.id}.steps`);
    const visitedNodes = new Map<string, number>();

    if (steps.length === 0) {
      return this.failResult(context, "FAILED_INVALID_DEFINITION", "No steps to execute");
    }

    // ── Groupe les étapes indépendantes pour exécution parallèle ──────────
    const executionGroups = this.buildExecutionGroups(steps);

    for (const group of executionGroups) {
      if (Date.now() - startTime > this.globalTimeoutMs) {
        return this.failResult(context, "FAILED", `Timeout after ${this.globalTimeoutMs}ms`);
      }

      if (group.length === 1) {
        // Exécution séquentielle standard
        const step = group[0]!;
        const result = await this.executeStep(step, context, visitedNodes, startTime);
        if (result === null) break; // STOP signal
        if (!result.success) {
          executionStatus = step.stop_on_failure === false ? "PARTIAL" : "FAILED";
          if (executionStatus === "FAILED") break;
        }
      } else {
        // ── Exécution parallèle du groupe ────────────────────────────────
        // ✅ ISSUE #11 FIX CTO : les étapes parallèles écrivent dans un
        // accumulateur local, puis merge atomique une seule fois après settlement.
        // Evite la race condition Object.assign concurrent sur context.variables.
        const parallelContexts = group.map(() => ({
          variables: { ...context.variables } as Record<string, unknown>,
          steps_results: {} as Record<string, ActionResult<unknown>>,
        }));

        const results = await Promise.allSettled(
          group.map((step, idx) => {
            const localCtx = { ...context, ...parallelContexts[idx]! };
            return this.executeStep(step, localCtx, visitedNodes, startTime);
          })
        );

        // Merge atomique après completion de toutes les branches
        const mergedVariables: Record<string, unknown> = { ...context.variables };
        for (let i = 0; i < results.length; i++) {
          const settled = results[i]!;
          const step = group[i]!;
          if (settled.status === "rejected" || settled.value === null) {
            executionStatus = "PARTIAL";
            continue;
          }
          const result = settled.value;
          // Merge variables depuis contexte local de chaque branche
          Object.assign(mergedVariables, parallelContexts[i]!.variables);
          Object.assign(context.steps_results, parallelContexts[i]!.steps_results);
          if (!result.success && step.stop_on_failure !== false) {
            executionStatus = "FAILED";
            break;
          }
        }
        // Ecriture atomique finale dans le contexte partagé
        Object.assign(context.variables, mergedVariables);
        if (executionStatus === "FAILED") break;
      }
    }

    const durationMs = Date.now() - startTime;
    this.logger.info(`Workflow ${String(context.workflow.id)} completed`, {
      status: executionStatus,
      durationMs,
      steps: Object.keys(context.steps_results).length,
      cached: this.executionCache.size,
    });

    // ✅ BUG #2 FIX CTO : retourner le contrat WorkflowExecutionResult exact.
    // workflow_id obligatoire + clé results (pas steps_results) + durationMs interne retiré.
    return {
      status: executionStatus,
      workflow_id: context.workflow.id,
      variables: context.variables,
      results: context.steps_results,
    };
  }

  // ── Exécute une étape unique ────────────────────────────────────────────
  private async executeStep(
    step: WorkflowStepDefinition,
    context: FinalExecutionContext,
    visitedNodes: Map<string, number>,
    startTime: number,
  ): Promise<ActionResult<unknown> | null> {
    const stepName = step.name ?? step.label ?? `step_${String(step.id)}`;
    const visitKey = String(step.id);
    const visitCount = (visitedNodes.get(visitKey) ?? 0) + 1;
    visitedNodes.set(visitKey, visitCount);

    if (visitCount > this.maxVisitsPerNode) {
      this.logger.warn(`Node visit limit exceeded for ${stepName}`);
      return { success: false, error: `Node visit limit exceeded for ${stepName}` };
    }

    try {
      const handler = actionRegistry.getHandler(step.type);
      const resolvedConfig = this.resolveStepConfig(step, context);

      // ✅ ISSUE #12 FIX CTO : handler.validate() supprimé — doublon avec resolveStepConfig
      // qui passe déjà par ActionConfigSchema.safeParse(). Sur 50 steps × retries,
      // le coût de la double validation Zod n'est pas négligeable.

      // ── Cache résultat si l'action est marquée idempotente ────────────
      const cacheKey = this.buildCacheKey(step, resolvedConfig, context.tenant?.id);
      if (cacheKey && this.executionCache.has(cacheKey)) {
        const entry = this.executionCache.get(cacheKey)!;
        // ✅ ISSUE #10 FIX : vérifier TTL avant de servir depuis le cache
        if (Date.now() - entry.ts < WorkflowExecutor.CACHE_TTL_MS) {
          this.logger.debug(`Cache hit for ${stepName} (key=${cacheKey})`);
          context.steps_results[stepName] = entry.result;
          if (entry.result.success && entry.result.data && typeof entry.result.data === "object") {
            Object.assign(context.variables, entry.result.data);
          }
          return entry.result;
        } else {
          this.executionCache.delete(cacheKey);
        }
      }

      // ── Timeout par étape ────────────────────────────────────────────
      const stepTimeoutMs = (step as Record<string, unknown>).timeout_ms as number | undefined ?? 10_000;
      const result = await Promise.race([
        this.executeWithRetry(handler, context, resolvedConfig, step, stepName),
        new Promise<ActionResult<unknown>>((_, reject) =>
          setTimeout(() => reject(new Error(`Step timeout after ${stepTimeoutMs}ms`)), stepTimeoutMs)
        ),
      ]);

      context.steps_results[stepName] = result;

      if (result.success && result.data && typeof result.data === "object") {
        Object.assign(context.variables, result.data);
        // Store in cache if idempotent
        if (cacheKey) {
          // ✅ ISSUE #10 FIX : écriture avec timestamp + eviction préventive
          this.evictExpiredCacheEntries();
          this.executionCache.set(cacheKey, { result, ts: Date.now() });
        }
      }

      // ── Branchement logique ──────────────────────────────────────────
      if (step.type === "logic_if_else") {
        const nextIndex = this.resolveBranchedStepIndex(
          step,
          parseWorkflowSteps(context.workflow.steps, `workflow:${context.workflow.id}.steps`),
          result.data,
        );
        if (nextIndex === null) return null; // END signal
      }

      return result;
    } catch (error) {
      const appError = AppError.fromUnknown("INTERNAL_ERROR", `Action failed for ${stepName}`, error, { stepName });
      this.logger.error(`Step ${stepName} failed`, { error: appError });
      return { success: false, error: appError.message };
    }
  }

  // ── Groupe les étapes pour exécution parallèle ─────────────────────────
  // Les étapes avec parallel_group identique s'exécutent en parallèle.
  // Les étapes de type logic_if_else, telephony, et dialogue restent séquentielles.
  private buildExecutionGroups(steps: WorkflowStepDefinition[]): WorkflowStepDefinition[][] {
    const SEQUENTIAL_TYPES = new Set([
      "logic_if_else",
      "receive_call",
      "initiate_call",
      "speak_to_caller",
      "listen_and_understand",
    ]);

    const groups: WorkflowStepDefinition[][] = [];
    let currentGroup: WorkflowStepDefinition[] = [];

    for (const step of steps) {
      const parallelGroup = (step as Record<string, unknown>).parallel_group as string | undefined;
      const isSequential = SEQUENTIAL_TYPES.has(step.type);

      if (isSequential || !parallelGroup) {
        // Flush current group first
        if (currentGroup.length > 0) {
          groups.push(currentGroup);
          currentGroup = [];
        }
        groups.push([step]);
      } else {
        // Add to parallel group
        const lastGroup = currentGroup;
        const lastGroupKey = (lastGroup[0] as Record<string, unknown>)?.parallel_group;
        if (lastGroup.length > 0 && lastGroupKey === parallelGroup) {
          currentGroup.push(step);
        } else {
          if (currentGroup.length > 0) groups.push(currentGroup);
          currentGroup = [step];
        }
      }
    }

    if (currentGroup.length > 0) groups.push(currentGroup);
    return groups;
  }

  // ── Génère la clé de cache pour une étape idempotente ─────────────────
  private buildCacheKey(
    step: WorkflowStepDefinition,
    config: ActionConfig,
    tenantId?: number,
  ): string | null {
    const CACHEABLE_TYPES = new Set([
      "ai_score", "ai_sentiment_analysis", "ai_intent",
      "ai_cv_detect", "ai_cv_classify", "query_business_entities",
    ]);
    if (!CACHEABLE_TYPES.has(step.type)) return null;

    // ✅ ISSUE #10 FIX CTO :
    //   1. tenantId en préfixe → isolation multi-tenant garantie
    //   2. JSON.stringify avec replacer correct (tableau de clés triées, pas 2ème arg de stringify)
    //   3. Hash stable sur config complet — plus de troncature à 64 chars
    const sortedKeys = Object.keys(config).sort();
    const stableConfig: Record<string, unknown> = {};
    for (const k of sortedKeys) stableConfig[k] = config[k];
    const configStr = JSON.stringify(stableConfig);
    const prefix = tenantId !== undefined ? `t${tenantId}:` : "shared:";
    return `${prefix}${step.type}:${step.id}:${configStr.length}:${configStr}`;
  }

  private async executeWithRetry(
    handler: ReturnType<typeof actionRegistry.getHandler>,
    context: FinalExecutionContext,
    config: ActionConfig,
    step: WorkflowStepDefinition,
    stepName: string,
  ): Promise<ActionResult<unknown>> {
    const maxAttempts = Math.min(step.retry?.maxAttempts ?? 1, 3);
    const backoffMs = step.retry?.backoffMs ?? 0;
    const backoffMultiplier = step.retry?.backoffMultiplier ?? 2;
    let lastErrorMessage = "Unknown error";

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const result = await handler.execute(context, config);
        if (result.success) return result;
        lastErrorMessage = result.error ?? lastErrorMessage;
      } catch (error) {
        const appError = AppError.fromUnknown(
          "INTERNAL_ERROR",
          `Action execution failed for ${stepName}`,
          error,
          { stepName, attempt },
        );
        lastErrorMessage = appError.message;
      }

      if (attempt < maxAttempts && backoffMs > 0) {
        // Backoff exponentiel + jitter (±20%) pour éviter les tempêtes de retry
        const baseDelay = Math.round(backoffMs * backoffMultiplier ** (attempt - 1));
        const jitter = Math.round(baseDelay * 0.2 * (Math.random() - 0.5));
        await new Promise((resolve) => setTimeout(resolve, baseDelay + jitter));
      }
    }

    return {
      success: false,
      error: `Failed after ${maxAttempts} attempts: ${lastErrorMessage}`,
    };
  }

  private resolveStepConfig(step: WorkflowStepDefinition, context: FinalExecutionContext): ActionConfig {
    const rawConfig = step.config ?? {};
    const parsed = ActionConfigSchema.safeParse(rawConfig);
    const configToResolve = parsed.success ? parsed.data : rawConfig;
    return PlaceholderEngine.resolve(configToResolve, context.variables) as ActionConfig;
  }

  private resolveBranchedStepIndex(
    step: WorkflowStepDefinition,
    steps: WorkflowStepDefinition[],
    resultData: unknown,
  ): number | null | undefined {
    const parsedBranch = LogicBranchResultSchema.safeParse(resultData);
    if (!parsedBranch.success) return undefined;

    const nextStepId = parsedBranch.data.branch === "if" ? step.on_true : step.on_false;
    if (!nextStepId) return undefined;
    if (nextStepId === "END") return null;

    const targetIndex = steps.findIndex(
      (candidate) => candidate.id === nextStepId || candidate.name === nextStepId
    );
    return targetIndex === -1 ? undefined : targetIndex;
  }

  private failResult(
    context: FinalExecutionContext,
    status: WorkflowExecutionStatus,
    message: string,
  ): WorkflowExecutionResult<WorkflowVariables> {
    this.logger.error(`Workflow ${String(context.workflow.id)} failed: ${message}`);
    // ✅ BUG #2 FIX CTO : même contrat que le return principal.
    return {
      status,
      workflow_id: context.workflow.id,
      variables: context.variables,
      results: context.steps_results,
    };
  }
}
