import { getAnthropicClient, ANTHROPIC_MODELS } from "./anthropicClient";
import { logger } from "../infrastructure/logger";

/**
 * AI FAILOVER SERVICE - Gestion de la résilience multi-modèle
 * ✅ Détecte les pannes ou latences OpenAI
 * ✅ Bascule automatiquement vers Claude 3 Haiku (Anthropic)
 */
export class AIFailoverService {
  private static LATENCY_THRESHOLD = 2500; // 2.5 secondes avant bascule

  /**
   * Exécute une complétion avec stratégie de failover
   */
  static async executeWithFailover<T>(
    openaiCall: () => Promise<T>,
    anthropicFallback: () => Promise<T>,
    callId: string
  ): Promise<T> {
    const startTime = Date.now();
    
    try {
      // Tentative avec OpenAI (Priorité 1)
      const result = await Promise.race([
        openaiCall(),
        new Promise<never>((_, reject) => 
          setTimeout(() => reject(new Error("OPENAI_TIMEOUT")), this.LATENCY_THRESHOLD)
        )
      ]);
      
      const duration = Date.now() - startTime;
      logger.debug(`[AIFailover] OpenAI success in ${duration}ms for ${callId}`);
      return result;

    } catch (error: any) {
      const duration = Date.now() - startTime;
      const isTimeout = error.message === "OPENAI_TIMEOUT";
      
      logger.warn(`[AIFailover] OpenAI ${isTimeout ? 'Timeout' : 'Error'} after ${duration}ms for ${callId}. Basculement vers Anthropic...`);
      
      try {
        // Tentative avec Anthropic (Failover)
        const fallbackStartTime = Date.now();
        const result = await anthropicFallback();
        logger.info(`[AIFailover] Anthropic success in ${Date.now() - fallbackStartTime}ms for ${callId}`);
        return result;
      } catch (fallbackError: any) {
        logger.error(`[AIFailover] Échec critique des deux fournisseurs pour ${callId}`, { error: fallbackError.message });
        throw fallbackError;
      }
    }
  }
}
