import { getErrorMessage } from "../../../types/result"
/**
 * AI SUMMARY ACTION
 * Résume un texte ou une transcription.
 * ✅ BLOC 3 : Fallback intelligent et Output explicite.
 */

import { z } from "zod";
import type { ActionHandler, ActionResult } from "../../types";
import type { FinalExecutionContext } from "../structured-types";
import { invokeLLM } from "../../../_core/llm";
import { AI_MODEL } from "../../../_core/aiModels";
import { Logger } from "../../../infrastructure/logger";

const AISummaryConfigSchema = z.object({
  text: z.string().optional(),
  type: z.enum(["standard", "action_items", "sentiment_focus"]).optional(),
});
type AISummaryConfig = z.infer<typeof AISummaryConfigSchema>;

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

interface AISummaryResult {
  summary: string;
  summary_type: string;
  source_length: number;
}

function extractSummaryContent(response: unknown): string {
  const parsedResponse = InvokeResponseSchema.safeParse(response);
  if (!parsedResponse.success) {
    return "";
  }

  const content = parsedResponse.data.choices[0]?.message.content;
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("\n")
      .trim();
  }

  return "";
}

export class AISummaryAction implements ActionHandler<AISummaryConfig, FinalExecutionContext, AISummaryResult> {
  name = "ai_summary";
  private logger = new Logger("AISummaryAction");

  async execute(
    context: FinalExecutionContext,
    config: AISummaryConfig,
  ): Promise<ActionResult<AISummaryResult>> {
    try {
      const validatedConfig = AISummaryConfigSchema.parse(config);
      const eventData = context.event.data;
      const textToSummarize =
        validatedConfig.text ??
        context.variables.transcription ??
        context.variables.last_message ??
        (typeof eventData.text === "string" ? eventData.text : undefined);

      const summaryType = validatedConfig.type ?? "standard";

      if (!textToSummarize) {
        this.logger.warn("No text found for summarization, using empty fallback");
        return { success: false, error: "No text provided for summarization" };
      }

      let prompt = "Résume le texte suivant de manière concise et professionnelle.";
      if (summaryType === "action_items") {
        prompt = "Extrait uniquement les points d'action et les prochaines étapes du texte suivant.";
      } else if (summaryType === "sentiment_focus") {
        prompt = "Résume le texte en mettant l'accent sur le sentiment du client et ses frustrations éventuelles.";
      }

      const sanitizedText = textToSummarize.replace(/<[^>]*>?/gm, "").substring(0, 10000);

      const response = await invokeLLM(context.tenant.id, {
        model: AI_MODEL.DEFAULT,
        messages: [
          { role: "system", content: prompt },
          { role: "user", content: `TEXTE A RESUMER:\n"""\n${sanitizedText}\n"""` },
        ],
      });

      const summary = extractSummaryContent(response);

      const output: AISummaryResult = {
        summary: summary.trim(),
        summary_type: summaryType,
        source_length: textToSummarize.length,
      };

      context.variables.ai = {
        ...(context.variables.ai ?? {}),
        summary: output.summary,
      };
      context.variables.ai_summary = output.summary;

      return { success: true, data: output };
    } catch (error: unknown) {
      this.logger.error("AI Summarization failed", error, { workflow_id: context.workflow.id });
      return {
        success: false,
        error: error instanceof Error ? getErrorMessage(error) : String(error),
      };
    }
  }

  validate(config: Record<string, unknown>): boolean {
    return AISummaryConfigSchema.safeParse(config).success;
  }
}
