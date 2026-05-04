import { z } from "zod";
import { AppError } from "../_core/errors";
import { ACTION_TYPES, ActionTypeSchema } from "./action-types";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue | undefined };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(JsonValueSchema),
  ]),
);

export const WorkflowRetrySchema = z.object({
  maxAttempts: z.number().int().min(1).max(5).default(1),
  backoffMs: z.number().int().min(0).default(0),
  backoffMultiplier: z.number().min(1).default(1),
});

export const WorkflowStepSchema = z.object({
  id: z.union([z.string().min(1), z.number().int()]),
  type: ActionTypeSchema,
  name: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  config: z.record(JsonValueSchema).default({}),
  order: z.number().int().nonnegative().optional(),
  on_true: z.union([z.string().min(1), z.number().int()]).optional(),
  on_false: z.union([z.string().min(1), z.number().int()]).optional(),
  stop_on_failure: z.boolean().optional(),
  retry: WorkflowRetrySchema.optional(),
});

export const WorkflowStepListSchema = z.array(WorkflowStepSchema);

export const BlueprintActionSchema = z.object({
  type: ActionTypeSchema,
  config: z.record(JsonValueSchema).default({}),
});

// ✅ BUG #3 FIX CTO : BlueprintSchema accepte deux formats via union discriminée.
//
// Format A (flat, shared/blueprints.json) — conforme moteur WorkflowExecutor :
//   { id, name, industry, trigger, actions[], version }
//
// Format B (state-machine, shared/blueprints/*.json) — dialogue/téléphonie :
//   { id, name, industry, initialState, states[] }
//   Chaque state contient onEnter[], transitions[], onExit[].
//   Le moteur state-machine (StateMachine.ts) consomme ce format.
//
// Les deux formats coexistent intentionnellement — ils servent des runtimes différents.

export const StateMachineActionSchema = z.object({
  type: z.string().min(1),
  config: z.record(z.unknown()).optional(),
});

export const StateTransitionSchema = z.object({
  condition: z.string().optional(),
  targetState: z.string().min(1),
});

export const StateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  onEnter: z.array(StateMachineActionSchema).default([]),
  onExit: z.array(StateMachineActionSchema).default([]),
  transitions: z.array(StateTransitionSchema).default([]),
});

// Format B — state-machine (14 blueprints shared/blueprints/*.json)
export const StateMachineBlueprintSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  industry: z.string().min(1),
  description: z.string().optional(),
  initialState: z.string().min(1),
  fallbackState: z.string().optional(),
  context: z.record(z.unknown()).optional(),
  states: z.array(StateSchema).min(1),
  // champ présent dans whatsapp_vendor.json
  trigger: z.string().optional(),
  // champ présent dans universal_industry_scenarios.json
  industries: z.array(z.unknown()).optional(),
});

// Format A — flat (101 blueprints shared/blueprints.json)
export const FlatBlueprintSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  industry: z.string().min(1),
  description: z.string().min(1).optional(),
  systemPrompt: z.string().optional(),
  trigger: z.string().min(1),
  actions: z.array(BlueprintActionSchema).min(1),
  version: z.string().min(1),
});

// Union des deux formats — discriminée par la présence de states vs actions
export const BlueprintSchema = z.union([FlatBlueprintSchema, StateMachineBlueprintSchema]);

export const BlueprintCollectionSchema = z.array(BlueprintSchema);

// Types exportés
export type FlatBlueprint = z.infer<typeof FlatBlueprintSchema>;
export type StateMachineBlueprint = z.infer<typeof StateMachineBlueprintSchema>;

/**
 * Détecte le format d'un blueprint.
 */
export function isFlatBlueprint(bp: z.infer<typeof BlueprintSchema>): bp is FlatBlueprint {
  return "actions" in bp && Array.isArray((bp as Record<string, unknown>)["actions"]);
}

export function isStateMachineBlueprint(bp: z.infer<typeof BlueprintSchema>): bp is StateMachineBlueprint {
  return "states" in bp && Array.isArray((bp as Record<string, unknown>)["states"]);
}

export type WorkflowStepDefinition = z.infer<typeof WorkflowStepSchema>;
export type BlueprintDefinition = z.infer<typeof BlueprintSchema>;

function parseJsonString(raw: string, contextLabel: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw AppError.fromUnknown(
      "JSON_PARSE_ERROR",
      `${contextLabel} contains invalid JSON`,
      error,
      { contextLabel },
    );
  }
}

export function parseWorkflowSteps(input: unknown, contextLabel = "workflow.actions"): WorkflowStepDefinition[] {
  const rawValue = typeof input === "string" ? parseJsonString(input, contextLabel) : input;

  try {
    return WorkflowStepListSchema.parse(rawValue);
  } catch (error) {
    throw AppError.fromUnknown(
      "INVALID_WORKFLOW_DEFINITION",
      `Invalid workflow steps for ${contextLabel}`,
      error,
      { contextLabel },
    );
  }
}

export function parseBlueprintCollection(input: unknown): BlueprintDefinition[] {
  try {
    return BlueprintCollectionSchema.parse(input);
  } catch (error) {
    throw AppError.fromUnknown(
      "VALIDATION_ERROR",
      "Blueprint collection validation failed",
      error,
      { actionTypes: ACTION_TYPES },
    );
  }
}
