import Anthropic from '@anthropic-ai/sdk';
import { ENV } from "../_core/env";
import { logger } from "../infrastructure/logger";

/**
 * ANTHROPIC CLIENT - Service secondaire pour le Failover IA
 * Modèle utilisé : Claude 3 Haiku (Rapide et économique)
 */
let anthropicClient: Anthropic | null = null;

export function getAnthropicClient(): Anthropic | null {
  if (!ENV.anthropicApiKey) {
    logger.warn("[Anthropic] API Key manquante, le failover sera désactivé.");
    return null;
  }

  if (!anthropicClient) {
    anthropicClient = new Anthropic({
      apiKey: ENV.anthropicApiKey,
    });
  }
  return anthropicClient;
}

export const ANTHROPIC_MODELS = {
  FAILOVER: "claude-3-haiku-20240307",
};
