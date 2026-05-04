/**
 * AI PROVIDER SERVICE — Servicall V8
 * Gestion multi-provider (OpenAI + Claude/Anthropic) par tenant.
 *
 * Fonctionnalités :
 *   1. BYOK par provider : chaque tenant configure ses propres clés via l'interface
 *   2. Basculement MANUEL : l'admin choisit le provider actif depuis le panel
 *   3. Basculement AUTOMATIQUE : si N erreurs en T secondes → bascule sur le secondaire
 *   4. Circuit-breaker en mémoire (compteur d'erreurs par tenant, TTL configurable)
 *   5. Retour automatique au provider primaire après cooldown
 *   6. ✅ FIX P0 : Function-calling 100% iso entre OpenAI et Claude.
 *      - tools / tool_choice / response_format propagés aux deux providers
 *      - ToolUseBlock Anthropic ⇄ tool_calls OpenAI (aller-retour fidèle)
 *      - role:"tool" + tool_call_id ⇄ user/tool_result content blocks Anthropic
 *      - Le code appelant (whatsappAIService, whatsappOwnerAgentService, etc.)
 *        n'a aucun changement à faire : le contrat OpenAI est conservé en sortie.
 *
 * Providers supportés :
 *   - 'openai'  : API OpenAI (gpt-4o, gpt-4o-mini, etc.)
 *   - 'claude'  : API Anthropic (claude-sonnet-4-5, claude-haiku-4-5, etc.)
 */

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { logger } from "../infrastructure/logger";
import { getAPIKey } from "./byokService";
import { ENV } from "../_core/env";
import type {
  InvokeParams,
  InvokeResult,
  Message,
  Tool,
  ToolCall,
  ToolChoice,
  ResponseFormat,
} from "../_core/llm";

// ─── Types ────────────────────────────────────────────────────────────────────

export type AIProvider = "openai" | "claude";

export interface ProviderConfig {
  provider: AIProvider;
  model?: string;
  apiKey: string;
}

export interface FailoverConfig {
  mode: "manual" | "auto" | "disabled";
  activeProvider: AIProvider;
  autoThresholdErrors: number;
  autoWindowSeconds: number;
  autoCooldownSeconds: number;
  lastFailoverAt?: Date | null;
}

export interface ProviderStatus {
  provider: AIProvider;
  configured: boolean;
  isActive: boolean;
  model: string;
}

export interface AIProviderSettings {
  failover: FailoverConfig;
  providers: ProviderStatus[];
}

// ─── Modèles par défaut ───────────────────────────────────────────────────────

export const DEFAULT_MODELS: Record<AIProvider, string> = {
  openai: "gpt-4o-mini",
  claude: "claude-haiku-4-5",
};

// Modèles disponibles exposés au frontend
export const AVAILABLE_MODELS: Record<AIProvider, string[]> = {
  openai: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo"],
  claude: [
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-haiku-4-5",
    "claude-sonnet-4-5",
  ],
};

// ─── Circuit-breaker en mémoire ───────────────────────────────────────────────
// Clé : `${tenantId}:${provider}` → { errors: number, windowStart: number }

interface CircuitState {
  errors: number;
  windowStart: number;
  trippedAt?: number; // timestamp du dernier trip
}

const circuitBreakers = new Map<string, CircuitState>();

function circuitKey(tenantId: number, provider: AIProvider): string {
  return `${tenantId}:${provider}`;
}

function getCircuit(tenantId: number, provider: AIProvider): CircuitState {
  const key = circuitKey(tenantId, provider);
  if (!circuitBreakers.has(key)) {
    circuitBreakers.set(key, { errors: 0, windowStart: Date.now() });
  }
  return circuitBreakers.get(key)!;
}

function recordError(tenantId: number, provider: AIProvider): void {
  const key = circuitKey(tenantId, provider);
  const state = getCircuit(tenantId, provider);
  const now = Date.now();

  // Reset la fenêtre si expirée
  const config = failoverConfigCache.get(tenantId);
  const windowMs = (config?.autoWindowSeconds ?? 60) * 1000;

  if (now - state.windowStart > windowMs) {
    state.errors = 1;
    state.windowStart = now;
  } else {
    state.errors += 1;
  }
  circuitBreakers.set(key, state);
}

function resetCircuit(tenantId: number, provider: AIProvider): void {
  circuitBreakers.set(circuitKey(tenantId, provider), {
    errors: 0,
    windowStart: Date.now(),
  });
}

function isCircuitTripped(tenantId: number, provider: AIProvider): boolean {
  const state = getCircuit(tenantId, provider);
  const config = failoverConfigCache.get(tenantId);
  return state.errors >= (config?.autoThresholdErrors ?? 3);
}

// ─── Cache des configs failover (évite une DB query par appel LLM) ───────────

const failoverConfigCache = new Map<
  number,
  FailoverConfig & { cachedAt: number }
>();
const FAILOVER_CACHE_TTL_MS = 30_000; // 30 secondes

async function getFailoverConfig(tenantId: number): Promise<FailoverConfig> {
  const cached = failoverConfigCache.get(tenantId);
  if (cached && Date.now() - cached.cachedAt < FAILOVER_CACHE_TTL_MS) {
    const { cachedAt: _c, ...config } = cached;
    return config;
  }

  // Lecture DB
  try {
    const { db, sql } = await import("../db");
    const rows = await db.execute(
      sql`SELECT mode, active_provider, auto_threshold_errors, auto_window_seconds,
               auto_cooldown_seconds, last_failover_at
          FROM tenant_ai_failover_config
          WHERE tenant_id = ${tenantId}
          LIMIT 1`
    );

    if (rows.rows && rows.rows.length > 0) {
      const row = rows.rows[0] as Record<string, unknown>;
      const config: FailoverConfig = {
        mode: (row["mode"] as FailoverConfig["mode"]) ?? "manual",
        activeProvider: (row["active_provider"] as AIProvider) ?? "openai",
        autoThresholdErrors: Number(row["auto_threshold_errors"] ?? 3),
        autoWindowSeconds: Number(row["auto_window_seconds"] ?? 60),
        autoCooldownSeconds: Number(row["auto_cooldown_seconds"] ?? 300),
        lastFailoverAt: row["last_failover_at"]
          ? new Date(row["last_failover_at"] as string)
          : null,
      };
      failoverConfigCache.set(tenantId, { ...config, cachedAt: Date.now() });
      return config;
    }
  } catch (err) {
    logger.warn("[AIProvider] Failed to load failover config from DB", {
      tenantId,
      err,
    });
  }

  // Défaut si aucune config en DB
  const defaultConfig: FailoverConfig = {
    mode: "manual",
    activeProvider: "openai",
    autoThresholdErrors: 3,
    autoWindowSeconds: 60,
    autoCooldownSeconds: 300,
    lastFailoverAt: null,
  };
  failoverConfigCache.set(tenantId, {
    ...defaultConfig,
    cachedAt: Date.now(),
  });
  return defaultConfig;
}

export function invalidateFailoverCache(tenantId: number): void {
  failoverConfigCache.delete(tenantId);
}

// ─── Résolution du provider actif ────────────────────────────────────────────

/**
 * Détermine quel provider utiliser pour ce tenant.
 *
 * Logique :
 *   mode=disabled → toujours openai (aucun basculement)
 *   mode=manual   → activeProvider configuré par l'admin
 *   mode=auto     → activeProvider, sauf si circuit trippé → bascule sur l'autre
 */
export async function resolveActiveProvider(
  tenantId: number
): Promise<AIProvider> {
  const config = await getFailoverConfig(tenantId);

  if (config.mode === "disabled") return "openai";
  if (config.mode === "manual") return config.activeProvider;

  // Mode auto : vérifier le circuit du provider actif
  if (config.mode === "auto") {
    const active = config.activeProvider;
    const fallback: AIProvider = active === "openai" ? "claude" : "openai";

    if (isCircuitTripped(tenantId, active)) {
      // Vérifier si le cooldown est passé pour retour au primaire
      if (config.lastFailoverAt) {
        const elapsed =
          (Date.now() - config.lastFailoverAt.getTime()) / 1000;
        if (elapsed > config.autoCooldownSeconds) {
          // Retour au primaire : reset circuit + update DB
          await switchActiveProvider(tenantId, active, "auto-recovery");
          resetCircuit(tenantId, fallback);
          return active;
        }
      }
      logger.warn(
        `[AIProvider] Circuit tripped for ${active}, using ${fallback}`,
        { tenantId }
      );
      return fallback;
    }
  }

  return config.activeProvider;
}

/**
 * Change le provider actif (manuel ou auto-recovery).
 * Met à jour la DB et invalide le cache.
 */
export async function switchActiveProvider(
  tenantId: number,
  provider: AIProvider,
  reason: "manual" | "auto-failover" | "auto-recovery" = "manual"
): Promise<void> {
  try {
    const { db, sql } = await import("../db");
    await db.execute(
      sql`INSERT INTO tenant_ai_failover_config
            (tenant_id, active_provider, last_failover_at, updated_at)
          VALUES
            (${tenantId}, ${provider},
             ${reason !== "manual" ? new Date() : null},
             NOW())
          ON CONFLICT (tenant_id) DO UPDATE
            SET active_provider = EXCLUDED.active_provider,
                last_failover_at = EXCLUDED.last_failover_at,
                updated_at = NOW()`
    );
    invalidateFailoverCache(tenantId);
    logger.info(`[AIProvider] Switched to ${provider} (${reason})`, {
      tenantId,
    });
  } catch (err) {
    logger.error("[AIProvider] Failed to switch provider in DB", {
      tenantId,
      provider,
      err,
    });
  }
}

/**
 * Sauvegarde la configuration complète du failover pour un tenant.
 */
export async function saveFailoverConfig(
  tenantId: number,
  config: Partial<FailoverConfig>
): Promise<void> {
  const { db, sql } = await import("../db");
  await db.execute(
    sql`INSERT INTO tenant_ai_failover_config
          (tenant_id, mode, active_provider, auto_threshold_errors,
           auto_window_seconds, auto_cooldown_seconds, updated_at)
        VALUES
          (${tenantId},
           ${config.mode ?? "manual"},
           ${config.activeProvider ?? "openai"},
           ${config.autoThresholdErrors ?? 3},
           ${config.autoWindowSeconds ?? 60},
           ${config.autoCooldownSeconds ?? 300},
           NOW())
        ON CONFLICT (tenant_id) DO UPDATE
          SET mode                  = EXCLUDED.mode,
              active_provider       = EXCLUDED.active_provider,
              auto_threshold_errors = EXCLUDED.auto_threshold_errors,
              auto_window_seconds   = EXCLUDED.auto_window_seconds,
              auto_cooldown_seconds = EXCLUDED.auto_cooldown_seconds,
              updated_at            = NOW()`
  );
  invalidateFailoverCache(tenantId);
}

/**
 * Retourne le statut de tous les providers pour un tenant (clé configurée ou non).
 */
export async function getProviderStatuses(
  tenantId: number
): Promise<AIProviderSettings> {
  const [openaiKey, claudeKey, failoverConfig] = await Promise.all([
    getAPIKey(tenantId, "openai").catch(() => null),
    getAPIKey(tenantId, "claude").catch(() => null),
    getFailoverConfig(tenantId),
  ]);

  return {
    failover: failoverConfig,
    providers: [
      {
        provider: "openai",
        configured: !!(
          openaiKey?.startsWith("sk-") ||
          (openaiKey == null && !!ENV.openaiApiKey)
        ),
        isActive: failoverConfig.activeProvider === "openai",
        model: DEFAULT_MODELS.openai,
      },
      {
        provider: "claude",
        configured: !!(
          claudeKey?.startsWith("sk-ant-") ||
          (claudeKey == null && !!ENV.anthropicApiKey)
        ),
        isActive: failoverConfig.activeProvider === "claude",
        model: DEFAULT_MODELS.claude,
      },
    ],
  };
}

// ─── Résolution des clés par provider ────────────────────────────────────────

async function resolveKey(
  tenantId: number,
  provider: AIProvider
): Promise<string> {
  const byokProvider = provider === "claude" ? "claude" : "openai";
  try {
    const byokKey = await getAPIKey(tenantId, byokProvider);
    if (byokKey) {
      const isValid =
        provider === "claude"
          ? byokKey.startsWith("sk-ant-")
          : byokKey.startsWith("sk-");
      if (isValid) {
        logger.debug(`[AIProvider] Using BYOK ${provider} key for tenant`, {
          tenantId,
        });
        return byokKey;
      }
    }
  } catch (err) {
    logger.warn(`[AIProvider] BYOK ${provider} key lookup failed`, {
      tenantId,
      err,
    });
  }

  // Fallback clé globale ENV
  const envKey =
    provider === "claude" ? ENV.anthropicApiKey : ENV.openaiApiKey;
  return envKey ?? "";
}

// ─── Helpers de normalisation (communs OpenAI / Claude) ──────────────────────

function clampMaxTokens(params: InvokeParams, fallback = 2048): number {
  const requested =
    typeof params.max_tokens === "number" && Number.isFinite(params.max_tokens)
      ? params.max_tokens
      : typeof params.maxTokens === "number" && Number.isFinite(params.maxTokens)
        ? params.maxTokens
        : fallback;
  return Math.min(32768, Math.max(1, Math.floor(requested)));
}

function clampTemperature(t: number | undefined): number | undefined {
  if (typeof t !== "number" || !Number.isFinite(t)) return undefined;
  return Math.min(2, Math.max(0, t));
}

function pickToolChoice(
  params: InvokeParams
): ToolChoice | undefined {
  return params.toolChoice ?? params.tool_choice;
}

function pickResponseFormat(
  params: InvokeParams
):
  | { type: "json_schema"; json_schema: { name: string; schema: Record<string, unknown>; strict?: boolean } }
  | { type: "text" }
  | { type: "json_object" }
  | undefined {
  const explicit = params.responseFormat ?? params.response_format;
  if (explicit) return explicit as ReturnType<typeof pickResponseFormat>;

  const schema = params.outputSchema ?? params.output_schema;
  if (!schema) return undefined;
  if (!schema.name || !schema.schema) return undefined;

  return {
    type: "json_schema",
    json_schema: {
      name: schema.name,
      schema: schema.schema,
      ...(typeof schema.strict === "boolean" ? { strict: schema.strict } : {}),
    },
  };
}

function messageContentToText(
  content: Message["content"] | undefined
): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "type" in part) {
          if (part.type === "text") return (part as { text: string }).text ?? "";
          // image / file → représentation textuelle de fallback
          return "";
        }
        return "";
      })
      .join("");
  }
  // Object isolé
  if (typeof content === "object" && "type" in (content as object)) {
    const c = content as { type: string; text?: string };
    if (c.type === "text") return c.text ?? "";
  }
  return "";
}

// ─── Dispatcher OpenAI ────────────────────────────────────────────────────────
//
// FIX : on propage tools / tool_choice / response_format / temperature /
// max_tokens et on transmet les messages tels quels. Le SDK OpenAI accepte
// déjà role:"tool" + tool_call_id, et les assistant messages avec tool_calls.

async function invokeOpenAI(
  apiKey: string,
  params: InvokeParams
): Promise<InvokeResult> {
  const client = new OpenAI({
    apiKey,
    baseURL: ENV.openaiApiUrl || "https://api.openai.com/v1",
    timeout: 30_000,
    maxRetries: 0,
  });

  const model = params.model ?? DEFAULT_MODELS.openai;
  const maxTokens = clampMaxTokens(params);
  const temperature = clampTemperature(params.temperature);
  const toolChoice = pickToolChoice(params);
  const responseFormat = pickResponseFormat(params);

  const messages =
    params.messages as unknown as OpenAI.Chat.ChatCompletionMessageParam[];

  const request: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
    model,
    messages,
    max_tokens: maxTokens,
  };

  if (temperature !== undefined) request.temperature = temperature;

  if (params.tools && params.tools.length > 0) {
    request.tools = params.tools as OpenAI.Chat.ChatCompletionTool[];
  }

  if (toolChoice !== undefined) {
    if (toolChoice === "none" || toolChoice === "auto" || toolChoice === "required") {
      request.tool_choice = toolChoice;
    } else if (typeof toolChoice === "object" && "name" in toolChoice) {
      request.tool_choice = {
        type: "function",
        function: { name: (toolChoice as { name: string }).name },
      };
    } else if (typeof toolChoice === "object" && "type" in toolChoice) {
      request.tool_choice = toolChoice as OpenAI.Chat.ChatCompletionToolChoiceOption;
    }
  }

  if (responseFormat) {
    request.response_format =
      responseFormat as OpenAI.Chat.ChatCompletionCreateParams["response_format"];
  }

  const response = await client.chat.completions.create(request);

  return {
    id: response.id,
    created: response.created,
    model: response.model,
    choices: response.choices.map((c) => {
      const msg: InvokeResult["choices"][number]["message"] = {
        role: c.message.role as "assistant",
        content: c.message.content ?? "",
      };
      const tcs = (c.message as { tool_calls?: OpenAI.Chat.ChatCompletionMessageToolCall[] }).tool_calls;
      if (tcs && tcs.length > 0) {
        // OpenAI v6 distingue function tool calls et custom tool calls.
        // On ne propage que les function tool calls (les custom n'existent pas chez Claude
        // et le code consommateur — whatsappAIService — n'utilise que function calls).
        const functionCalls = tcs.filter(
          (tc): tc is OpenAI.Chat.ChatCompletionMessageFunctionToolCall =>
            (tc as { type?: string }).type === "function" || "function" in tc
        );
        if (functionCalls.length > 0) {
          msg.tool_calls = functionCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: {
              name: tc.function.name,
              arguments: tc.function.arguments ?? "",
            },
          }));
        }
      }
      return {
        index: c.index,
        message: msg,
        finish_reason: c.finish_reason,
      };
    }),
    usage: response.usage
      ? {
          prompt_tokens: response.usage.prompt_tokens,
          completion_tokens: response.usage.completion_tokens,
          total_tokens: response.usage.total_tokens,
        }
      : undefined,
  };
}

// ─── Dispatcher Claude / Anthropic ───────────────────────────────────────────
//
// FIX P0 (le bug que tu signales) :
//
//   Avant :
//     - tools, tool_choice, response_format → IGNORÉS
//     - assistant.tool_calls + role:"tool" → écrasés par JSON.stringify (Claude ne les voyait pas)
//     - ToolUseBlock dans la réponse → discardés (filter c.type === "text")
//   Conséquence : sur tenant Claude, l'agent WhatsApp ne déclenchait JAMAIS de tool
//   → check_stock, create_order, request_payment perdus en silence.
//
//   Après :
//     - Conversion OpenAI → Anthropic des messages (system extrait, user/assistant/tool
//       avec tool_use / tool_result content blocks)
//     - tools convertis (function.parameters → input_schema)
//     - tool_choice converti ("auto"/"required"/by-name → format Anthropic)
//     - Sortie Anthropic re-traduite en format OpenAI : tool_use → tool_calls,
//       finish_reason "tool_use" → "tool_calls" (compatibilité agentic loop existante)

type AnthropicMessage = Anthropic.MessageParam;
type AnthropicToolUseBlock = Anthropic.ToolUseBlock;
type AnthropicTextBlock = Anthropic.TextBlock;

function convertToolsToAnthropic(
  tools: Tool[] | undefined
): Anthropic.Tool[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map<Anthropic.Tool>((t) => {
    const params = t.function.parameters ?? {
      type: "object",
      properties: {},
    };
    return {
      name: t.function.name,
      description: t.function.description,
      // Anthropic requiert input_schema = JSON Schema (object)
      input_schema: params as Anthropic.Tool["input_schema"],
    };
  });
}

function convertToolChoiceToAnthropic(
  toolChoice: ToolChoice | undefined,
  hasTools: boolean
): Anthropic.MessageCreateParams["tool_choice"] | undefined {
  if (!toolChoice || !hasTools) return undefined;

  if (toolChoice === "auto") return { type: "auto" };
  if (toolChoice === "none") {
    // Anthropic n'a pas d'équivalent direct → on omet les tools en amont si none
    return undefined;
  }
  if (toolChoice === "required") return { type: "any" };

  if (typeof toolChoice === "object") {
    if ("name" in toolChoice) {
      return { type: "tool", name: (toolChoice as { name: string }).name };
    }
    if ("type" in toolChoice && toolChoice.type === "function") {
      return { type: "tool", name: toolChoice.function.name };
    }
  }
  return undefined;
}

/**
 * Convertit la liste de messages OpenAI (rôles system / user / assistant / tool)
 * vers le format Anthropic (system string + messages user/assistant avec
 * content blocks tool_use / tool_result).
 */
function convertMessagesToAnthropic(
  messages: Message[]
): { system: string; messages: AnthropicMessage[] } {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];

  // Buffer pour fusionner les role:"tool" consécutifs en un seul user-message
  // contenant plusieurs tool_result blocks (recommandé par Anthropic).
  let pendingToolResults: Anthropic.ToolResultBlockParam[] = [];

  const flushToolResults = () => {
    if (pendingToolResults.length > 0) {
      out.push({
        role: "user",
        content: pendingToolResults,
      });
      pendingToolResults = [];
    }
  };

  for (const m of messages) {
    if (m.role === "system") {
      systemParts.push(messageContentToText(m.content));
      continue;
    }

    if (m.role === "tool" || m.role === "function") {
      const toolCallId =
        (m as Message & { tool_call_id?: string }).tool_call_id ??
        (m as Message & { name?: string }).name ??
        "";
      pendingToolResults.push({
        type: "tool_result",
        tool_use_id: toolCallId,
        content: messageContentToText(m.content) || "",
      });
      continue;
    }

    // Tout message non-tool flushe d'abord les tool_results en attente
    flushToolResults();

    if (m.role === "user") {
      out.push({
        role: "user",
        content: messageContentToText(m.content) || "",
      });
      continue;
    }

    if (m.role === "assistant") {
      // L'assistant peut contenir : du texte ET/OU des tool_calls (format OpenAI).
      const textPart = messageContentToText(m.content);
      const toolCalls =
        (m as Message & { tool_calls?: ToolCall[] }).tool_calls ?? [];

      const blocks: Anthropic.ContentBlockParam[] = [];

      if (textPart && textPart.trim().length > 0) {
        blocks.push({ type: "text", text: textPart });
      }

      for (const tc of toolCalls) {
        let parsedInput: unknown = {};
        try {
          parsedInput = tc.function.arguments
            ? JSON.parse(tc.function.arguments)
            : {};
        } catch {
          // Si arguments est déjà un objet ou un JSON malformé, on retombe sur {}
          parsedInput = {};
        }
        blocks.push({
          type: "tool_use",
          id: tc.id,
          name: tc.function.name,
          input: (parsedInput ?? {}) as Record<string, unknown>,
        });
      }

      // Anthropic exige un content non vide
      if (blocks.length === 0) {
        blocks.push({ type: "text", text: "" });
      }

      out.push({
        role: "assistant",
        content: blocks,
      });
      continue;
    }
  }

  // Flush final
  flushToolResults();

  // Anthropic exige que la conversation commence par un message user.
  // Si elle commence par un assistant (rare), on injecte un user vide.
  if (out.length === 0 || out[0]!.role !== "user") {
    out.unshift({ role: "user", content: "." });
  }

  return {
    system: systemParts.join("\n").trim(),
    messages: out,
  };
}

/**
 * Re-traduit la réponse Anthropic (content blocks) vers le format OpenAI
 * attendu par tout le code existant (whatsappAIService, etc.).
 */
function convertAnthropicResponseToInvokeResult(
  response: Anthropic.Message
): InvokeResult {
  const textBlocks = response.content.filter(
    (c): c is AnthropicTextBlock => c.type === "text"
  );
  const toolUseBlocks = response.content.filter(
    (c): c is AnthropicToolUseBlock => c.type === "tool_use"
  );

  const textContent = textBlocks.map((c) => c.text).join("");

  const toolCalls: ToolCall[] = toolUseBlocks.map((b) => ({
    id: b.id,
    type: "function",
    function: {
      name: b.name,
      // Anthropic renvoie input en objet → on le re-sérialise pour matcher OpenAI
      arguments: JSON.stringify(b.input ?? {}),
    },
  }));

  // Mapping stop_reason Anthropic → finish_reason OpenAI (préserve la sémantique
  // attendue par les boucles agentic existantes : tool_calls vs stop)
  let finishReason: string | null = response.stop_reason ?? null;
  if (response.stop_reason === "tool_use") finishReason = "tool_calls";
  else if (response.stop_reason === "end_turn") finishReason = "stop";
  else if (response.stop_reason === "max_tokens") finishReason = "length";
  else if (response.stop_reason === "stop_sequence") finishReason = "stop";

  const message: InvokeResult["choices"][number]["message"] = {
    role: "assistant",
    content: textContent,
  };
  if (toolCalls.length > 0) message.tool_calls = toolCalls;

  return {
    id: response.id,
    created: Math.floor(Date.now() / 1000),
    model: response.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: response.usage.input_tokens,
      completion_tokens: response.usage.output_tokens,
      total_tokens:
        response.usage.input_tokens + response.usage.output_tokens,
    },
  };
}

async function invokeClaude(
  apiKey: string,
  params: InvokeParams
): Promise<InvokeResult> {
  const client = new Anthropic({ apiKey, timeout: 30_000 });

  const model = params.model ?? DEFAULT_MODELS.claude;
  const maxTokens = clampMaxTokens(params);
  const temperature = clampTemperature(params.temperature);

  const { system, messages: anthropicMessages } = convertMessagesToAnthropic(
    params.messages
  );

  const toolChoiceRaw = pickToolChoice(params);
  const isToolNone = toolChoiceRaw === "none";

  // Si tool_choice === "none", on n'envoie tout simplement pas les tools
  const anthropicTools = isToolNone
    ? undefined
    : convertToolsToAnthropic(params.tools);
  const anthropicToolChoice = convertToolChoiceToAnthropic(
    toolChoiceRaw,
    !!anthropicTools && anthropicTools.length > 0
  );

  // response_format json_schema/json_object → Anthropic n'a pas de mode JSON natif,
  // mais on peut renforcer l'instruction côté system pour préserver le contrat.
  const responseFormat = pickResponseFormat(params);
  let augmentedSystem = system;
  if (responseFormat) {
    if (responseFormat.type === "json_object") {
      augmentedSystem =
        (augmentedSystem ? augmentedSystem + "\n\n" : "") +
        "Réponds UNIQUEMENT avec un objet JSON valide, sans aucun texte avant ou après.";
    } else if (responseFormat.type === "json_schema") {
      augmentedSystem =
        (augmentedSystem ? augmentedSystem + "\n\n" : "") +
        `Réponds UNIQUEMENT avec un objet JSON valide conforme à ce schéma (sans texte additionnel) :\n${JSON.stringify(
          responseFormat.json_schema.schema
        )}`;
    }
  }

  const request: Anthropic.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: maxTokens,
    messages: anthropicMessages,
  };

  if (augmentedSystem && augmentedSystem.length > 0) {
    request.system = augmentedSystem;
  }
  if (temperature !== undefined) request.temperature = temperature;
  if (anthropicTools && anthropicTools.length > 0) {
    request.tools = anthropicTools;
  }
  if (anthropicToolChoice) {
    request.tool_choice = anthropicToolChoice;
  }

  const response = await client.messages.create(request);

  return convertAnthropicResponseToInvokeResult(response);
}

// ─── Point d'entrée principal ─────────────────────────────────────────────────

/**
 * invokeLLMWithProvider — remplace invokeLLM pour les appels multi-provider.
 *
 * Workflow :
 *   1. Résoudre le provider actif (manuel ou auto)
 *   2. Récupérer la clé (BYOK tenant > ENV global)
 *   3. Invoquer le provider (avec tools/tool_choice/response_format propagés)
 *   4. En cas d'erreur + mode=auto → enregistrer l'erreur dans le circuit-breaker
 *      → si threshold atteint : bascule automatique + réessai sur le secondaire
 */
export async function invokeLLMWithProvider(
  tenantId: number,
  params: InvokeParams
): Promise<InvokeResult> {
  const failoverConfig = await getFailoverConfig(tenantId);
  const activeProvider = await resolveActiveProvider(tenantId);
  const apiKey = await resolveKey(tenantId, activeProvider);

  if (!apiKey) {
    logger.error(`[AIProvider] No ${activeProvider} key for tenant`, {
      tenantId,
    });
    return buildFallbackResult("Aucune clé IA configurée pour ce compte");
  }

  try {
    const result =
      activeProvider === "claude"
        ? await invokeClaude(apiKey, params)
        : await invokeOpenAI(apiKey, params);

    // Succès : reset circuit-breaker du provider actif
    resetCircuit(tenantId, activeProvider);

    // Monitoring usage
    if (result.usage) {
      const { recordOpenAIUsage } = await import("./openaiUsageMonitor");
      await recordOpenAIUsage({
        tenantId,
        model: result.model,
        inputTokens: result.usage.prompt_tokens,
        outputTokens: result.usage.completion_tokens,
      }).catch(() => {});
    }

    return result;
  } catch (err: unknown) {
    logger.error(`[AIProvider] ${activeProvider} invocation failed`, {
      tenantId,
      err,
    });

    // Mode auto : enregistrer l'erreur et basculer si nécessaire
    if (failoverConfig.mode === "auto") {
      recordError(tenantId, activeProvider);

      if (isCircuitTripped(tenantId, activeProvider)) {
        const fallbackProvider: AIProvider =
          activeProvider === "openai" ? "claude" : "openai";
        const fallbackKey = await resolveKey(tenantId, fallbackProvider);

        if (fallbackKey) {
          logger.warn(
            `[AIProvider] Auto-failover: ${activeProvider} → ${fallbackProvider}`,
            { tenantId }
          );
          await switchActiveProvider(
            tenantId,
            fallbackProvider,
            "auto-failover"
          );

          try {
            const fallbackResult =
              fallbackProvider === "claude"
                ? await invokeClaude(fallbackKey, params)
                : await invokeOpenAI(fallbackKey, params);
            resetCircuit(tenantId, fallbackProvider);
            return fallbackResult;
          } catch (fallbackErr) {
            logger.error("[AIProvider] Fallback provider also failed", {
              tenantId,
              fallbackProvider,
              err: fallbackErr,
            });
          }
        }
      }
    }

    return buildFallbackResult("Service IA temporairement indisponible");
  }
}

function buildFallbackResult(message: string): InvokeResult {
  return {
    id: `fallback-${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    model: "fallback",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: message },
        finish_reason: "error",
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}
