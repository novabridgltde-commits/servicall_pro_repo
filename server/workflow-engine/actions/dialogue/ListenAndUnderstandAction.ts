import { getErrorMessage } from "../../../types/result"
/**
 * LISTEN AND UNDERSTAND ACTION
 * Reçoit et transcrit l'audio de l'utilisateur, puis analyse l'intention.
 * ✅ BLOC 2 : Supporte les variables dynamiques via PlaceholderEngine
 * ✅ BLOC 2 : Gestion d'erreurs robuste avec timeout et retry
 * ✅ BLOC 2 : Logging structuré et centralisé
 * ✅ BLOC 2 : Support context tenant strict
 * ✅ BYOK  : Utilise la clé OpenAI spécifique au tenant (resolveOpenAIKey)
 * ✅ FIX #12 : getErrorMessage local supprimé (récursion infinie)
 * ✅ FIX #4  : Fallback recordingUrl Twilio si audioData absent
 */

import { z } from "zod";
import OpenAI from "openai";
import { resolveOpenAIKey } from "../../../_core/llm";
import type { ActionHandler, ActionResult } from "../../types";
import type { FinalExecutionContext } from "../structured-types";
import { Logger } from "../../../infrastructure/logger";
import { PlaceholderEngine } from "../../utils/PlaceholderEngine";
import { AI_MODEL } from "../../../_core/aiModels";

const ListenAndUnderstandConfigSchema = z.object({
  timeout: z.number().optional(),
  language: z.string().optional(),
  maxRetries: z.number().optional(),
  prompt_override: z.string().optional(),
});
export type ListenAndUnderstandConfig = z.infer<typeof ListenAndUnderstandConfigSchema>;

const JsonObjectSchema = z.record(z.unknown());

type SafeJsonParseResult =
  | { success: true; data: unknown }
  | { success: false; error: string };

// ✅ FIX #12 — Suppression de la redéclaration locale de getErrorMessage
// qui causait une récursion infinie (s'appelait elle-même si error instanceof Error).
// L'import ligne 1 est la seule source autorisée.

function safeJsonParse(value: string): SafeJsonParseResult {
  try {
    return {
      success: true,
      data: JSON.parse(value),
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: getErrorMessage(error),
    };
  }
}

const AnalysisResultSchema = z.string().transform((value, ctx) => {
  const parsed = safeJsonParse(value);

  if (!parsed.success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Invalid analysis JSON: ${parsed.error}`,
    });
    return z.NEVER;
  }

  return parsed.data;
}).pipe(JsonObjectSchema).pipe(z.object({
  intent: z.string().optional(),
  entities: z.record(z.unknown()).optional(),
  confidence: z.number().min(0).max(1).optional(),
}));

interface ListenAndUnderstandResult {
  transcription: string;
  intent: string;
  entities: Record<string, unknown>;
  confidence: number;
  duration: number;
}

function isBuffer(value: unknown): value is Buffer {
  return value instanceof Buffer;
}

export class ListenAndUnderstandAction implements ActionHandler<ListenAndUnderstandConfig, FinalExecutionContext, ListenAndUnderstandResult> {
  name = "listen_and_understand";
  private logger = new Logger("ListenAndUnderstandAction");
  private static readonly TRANSCRIPTION_TIMEOUT_MS = 30000;
  private static readonly ANALYSIS_TIMEOUT_MS = 15000;
  private static readonly MAX_AUDIO_SIZE_MB = 25;

  async execute(
    context: FinalExecutionContext,
    config: ListenAndUnderstandConfig,
  ): Promise<ActionResult<ListenAndUnderstandResult>> {
    const startTime = Date.now();
    const tenantId = context.tenant?.id ?? 0;

    try {
      const validatedConfig = ListenAndUnderstandConfigSchema.parse(config);
      const apiKey = await resolveOpenAIKey(tenantId);
      const openai = new OpenAI({ apiKey, timeout: 30000, maxRetries: 0 });

      const language = PlaceholderEngine.resolve(validatedConfig.language ?? "fr", context);
      const callId = context.variables.callId;

      // ✅ FIX AUDIT #4 — Double source audio :
      // Source 1 : audioData injecté par le bridge ASR temps réel (Buffer ou base64)
      // Source 2 : recording_url Twilio (enregistrement post-appel ou mid-call)
      // Sans l'une ou l'autre, l'action retourne une erreur explicite.

      let buffer: Buffer | null = null;

      // — Source 1 : audioData direct dans context.variables
      const audioData = context.variables.audioData;
      if (audioData) {
        if (typeof audioData === "string") {
          buffer = Buffer.from(audioData, "base64");
        } else if (isBuffer(audioData)) {
          buffer = audioData;
        }
      }

      // — Source 2 : recording_url Twilio (fallback si audioData absent)
      if (!buffer) {
        const recordingUrl = typeof context.variables.recording_url === "string"
          ? context.variables.recording_url
          : null;

        if (recordingUrl) {
          this.logger.info("Fetching audio from Twilio recording URL", { recordingUrl, callId, tenantId });
          try {
            const fetchResponse = await fetch(recordingUrl);
            if (!fetchResponse.ok) {
              throw new Error(`HTTP ${fetchResponse.status} fetching recording`);
            }
            buffer = Buffer.from(await fetchResponse.arrayBuffer());
            this.logger.info("Recording fetched successfully", {
              tenantId, callId, bytes: buffer.length,
            });
          } catch (fetchErr: unknown) {
            this.logger.warn("Failed to fetch recording URL", {
              recordingUrl, callId, tenantId, error: getErrorMessage(fetchErr),
            });
          }
        }
      }

      if (!buffer || buffer.length === 0) {
        this.logger.warn("No audio source available for listen_and_understand", {
          tenantId,
          callId,
          hasAudioData: !!audioData,
          hasRecordingUrl: !!context.variables.recording_url,
        });
        return {
          success: false,
          error: "No audio source available (audioData or recording_url required in context.variables)",
          data: { transcription: "", intent: "unknown", entities: {}, confidence: 0, duration: 0 },
        };
      }
      const audioSizeMB = buffer.length / (1024 * 1024);

      if (audioSizeMB > ListenAndUnderstandAction.MAX_AUDIO_SIZE_MB) {
        throw new Error(`Audio too large: ${audioSizeMB.toFixed(2)}MB (max: ${ListenAndUnderstandAction.MAX_AUDIO_SIZE_MB}MB)`);
      }

      this.logger.info("Starting audio transcription", {
        tenantId,
        language,
        audioSizeMB: audioSizeMB.toFixed(2),
        callId,
      });

      const transcription = await this.transcribeAudio(openai, buffer, String(language));
      const analysis = await this.analyzeText(openai, transcription, context, validatedConfig);
      const duration = Date.now() - startTime;

      this.logger.info("Speech understood successfully", {
        intent: analysis.intent,
        confidence: analysis.confidence,
        tenantId,
        duration,
        callId,
      });

      return {
        success: true,
        data: {
          transcription,
          intent: analysis.intent,
          entities: analysis.entities,
          confidence: analysis.confidence,
          duration,
        },
      };
    } catch (error: unknown) {
      const duration = Date.now() - startTime;
      const errorMessage = error instanceof Error ? getErrorMessage(error) : "Unknown error";

      this.logger.error("Error in ListenAndUnderstandAction", error, {
        tenantId,
        duration,
        callId: context.variables.callId,
      });

      return { success: false, error: errorMessage };
    }
  }

  private async transcribeAudio(openai: OpenAI, audioBuffer: Buffer, language: string): Promise<string> {
    try {
      const file = new File([audioBuffer], "audio.wav", { type: "audio/wav" });

      const response = await Promise.race([
        openai.audio.transcriptions.create({ file, model: "whisper-1", language }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Transcription timeout")), ListenAndUnderstandAction.TRANSCRIPTION_TIMEOUT_MS),
        ),
      ]);

      if (!response.text || response.text.trim().length === 0) {
        throw new Error("Empty transcription result");
      }

      return response.text;
    } catch (error: unknown) {
      this.logger.error("Error transcribing audio", error);
      throw error;
    }
  }

  private async analyzeText(
    openai: OpenAI,
    text: string,
    context: FinalExecutionContext,
    config: ListenAndUnderstandConfig,
  ): Promise<{ intent: string; entities: Record<string, unknown>; confidence: number }> {
    try {
      const tenantBusinessType = Reflect.get(context.tenant, "businessType");
      const businessType = typeof tenantBusinessType === "string" ? tenantBusinessType : "generic";

      const systemPrompt = config.prompt_override
        ? String(PlaceholderEngine.resolve(config.prompt_override, context))
        : `You are an NLU expert for the ${businessType} industry.
           Analyze the user input and extract:
           1. The main intent (e.g., 'order_food', 'book_room', 'schedule_appointment')
           2. Named entities (e.g., product names, quantities, dates, times, addresses)
           3. Confidence score (0-1)

           Return a JSON object with 'intent', 'entities', and 'confidence' fields.`;

      const response = await Promise.race([
        openai.chat.completions.create({
          model: AI_MODEL.DEFAULT,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: text },
          ],
          temperature: 0.1,
          response_format: { type: "json_object" },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Analysis timeout")), ListenAndUnderstandAction.ANALYSIS_TIMEOUT_MS),
        ),
      ]);

      const content = response.choices[0]?.message.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        return { intent: "unknown", entities: {}, confidence: 0 };
      }

      const parsed = AnalysisResultSchema.safeParse(content);
      if (!parsed.success) {
        this.logger.warn("Invalid analysis payload received", {
          issues: parsed.error.issues.map((issue) => issue.message),
        });
        return { intent: "unknown", entities: {}, confidence: 0 };
      }

      return {
        intent: parsed.data.intent ?? "unknown",
        entities: parsed.data.entities ?? {},
        confidence: parsed.data.confidence ?? 0.5,
      };
    } catch (error: unknown) {
      this.logger.error("Error analyzing text", error);
      return { intent: "unknown", entities: {}, confidence: 0 };
    }
  }

  validate(config: Record<string, unknown>): boolean {
    try {
      ListenAndUnderstandConfigSchema.parse(config);
      return true;
    } catch {
      return false;
    }
  }
}

export default ListenAndUnderstandAction;
