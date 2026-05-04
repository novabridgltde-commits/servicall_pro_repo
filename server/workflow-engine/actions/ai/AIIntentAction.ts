import { getErrorMessage } from "../../../types/result"
/**
 * AI INTENT ACTION
 * Détecte l'intention du client à partir d'une transcription ou d'un message.
 * ✅ BLOC 3 : Support des fallbacks intelligents et variables d'output standardisées
 */

import { z } from "zod";
import type { ActionHandler, ActionResult } from "../../types";
import type { FinalExecutionContext } from "../structured-types";
import { invokeLLM } from "../../../_core/llm";
import { AI_MODEL } from "../../../_core/aiModels";
import { Logger } from "../../../infrastructure/logger";

const AIIntentConfigSchema = z.object({
  text: z.string().optional(),
});
type AIIntentConfig = z.infer<typeof AIIntentConfigSchema>;

const LLMContentPartSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
});

const InvokeResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.union([z.string(), z.array(LLMContentPartSchema)]).optional(),
    }),
  })).min(1),
});

interface AIIntentResult {
  detected_intent: string;
  intent_confidence: number;
  is_quote_request: boolean;
  is_appointment: boolean;
  is_complaint: boolean;
}

function extractMessageContent(response: unknown): string {
  const parsedResponse = InvokeResponseSchema.safeParse(response);
  if (!parsedResponse.success) {
    return "AUTRE|0";
  }

  const content = parsedResponse.data.choices[0]?.message.content;
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    const firstTextPart = content.find((part) => typeof part.text === "string" && part.text.length > 0);
    return firstTextPart?.text ?? "AUTRE|0";
  }

  return "AUTRE|0";
}

export class AIIntentAction implements ActionHandler<AIIntentConfig, FinalExecutionContext, AIIntentResult> {
  name = "ai_intent";
  private logger = new Logger("AIIntentAction");

  async execute(
    context: FinalExecutionContext,
    config: AIIntentConfig,
  ): Promise<ActionResult<AIIntentResult>> {
    try {
      const validatedConfig = AIIntentConfigSchema.parse(config);
      const eventData = context.event.data;
      const text =
        validatedConfig.text ??
        context.variables.transcription ??
        context.variables.last_message ??
        (typeof eventData.text === "string" ? eventData.text : undefined);

      if (!text) {
        return { success: false, error: "Aucun texte fourni pour l'analyse d'intention" };
      }

      const prompt = `
        Analyse le texte suivant et détermine l'intention principale du client.
        Choisis parmi les catégories suivantes : [DEMANDE_DEVIS, PRISE_RDV, RECLAMATION, QUESTION_TECHNIQUE, AUTRE].
        Réponds uniquement avec le nom de la catégorie et un score de confiance entre 0 et 1.
        Format: CATEGORIE|SCORE

        Texte : "${text}"
      `;

      const response = await invokeLLM(context.tenant.id, {
        model: AI_MODEL.DEFAULT,
        messages: [
          { role: "system", content: "Tu es un expert en analyse d'intentions client." },
          { role: "user", content: prompt },
        ],
      });

      const rawContent = extractMessageContent(response);
      const [intentRaw, scoreStr] = rawContent.split("|");
      const intent = (intentRaw ?? "AUTRE").trim();
      const score = Number.parseFloat(scoreStr ?? "0") || 0;

      this.logger.info(`Intention détectée : ${intent} (${score})`);

      const output: AIIntentResult = {
        detected_intent: intent,
        intent_confidence: score,
        is_quote_request: intent === "DEMANDE_DEVIS",
        is_appointment: intent === "PRISE_RDV",
        is_complaint: intent === "RECLAMATION",
      };

      context.variables.ai = {
        ...(context.variables.ai ?? {}),
        intent: output.detected_intent,
      };

      return { success: true, data: output };
    } catch (error: unknown) {
      this.logger.error("Échec de l'analyse d'intention", error);
      return {
        success: false,
        error: error instanceof Error ? getErrorMessage(error) : String(error),
      };
    }
  }

  validate(config: Record<string, unknown>): boolean {
    try {
      AIIntentConfigSchema.parse(config);
      return true;
    } catch {
      return false;
    }
  }
}
