/**
 * WORKFLOW ENGINE SINGLETON — SERVICALL BLOC 3
 * ─────────────────────────────────────────────────────────────
 * Garantit qu'UNE SEULE instance de WorkflowEngine existe pour
 * toute la durée de vie du process.
 *
 * 🎯 OBJECTIF BLOC 3 :
 *   - Stabiliser l'exécution du moteur de workflow
 *   - Préserver le cache (executionCache) entre les appels
 *   - Éviter la recréation de WorkflowExecutor en boucle
 *   - Comportement déterministe sous charge
 *
 * 🚫 INTERDICTIONS :
 *   - ❌ `new WorkflowEngine()` ailleurs dans le code
 *   - ❌ Recréer un executor dynamiquement
 *   - ❌ Stocker du state ailleurs que dans l'engine
 *   - ❌ Créer plusieurs instances silencieuses
 *
 * ✅ USAGE OBLIGATOIRE :
 *   import { WorkflowEngineSingleton } from "../workflow-engine/core/WorkflowEngineSingleton";
 *   const engine = WorkflowEngineSingleton.getInstance();
 */

import { WorkflowEngine } from "./WorkflowEngine";
import { Logger } from "../utils/Logger";

const logger = new Logger("WorkflowEngineSingleton");

export class WorkflowEngineSingleton {
  private static instance: WorkflowEngine | null = null;
  private static createdAt: Date | null = null;

  /**
   * Retourne l'unique instance de WorkflowEngine.
   * Crée l'instance au premier appel (lazy init).
   * Tous les appels suivants retournent la MÊME instance.
   */
  static getInstance(): WorkflowEngine {
    if (!WorkflowEngineSingleton.instance) {
      WorkflowEngineSingleton.instance = new WorkflowEngine();
      WorkflowEngineSingleton.createdAt = new Date();
      logger.info("[BLOC 3] WorkflowEngine singleton initialized", {
        createdAt: WorkflowEngineSingleton.createdAt.toISOString(),
      });
    }
    return WorkflowEngineSingleton.instance;
  }

  /**
   * Stats de monitoring / debug.
   * Expose la taille du cache d'exécution interne (via l'engine).
   */
  static getStats(): {
    initialized: boolean;
    createdAt: string | null;
    cacheSize: number;
  } {
    if (!WorkflowEngineSingleton.instance) {
      return { initialized: false, createdAt: null, cacheSize: 0 };
    }
    const cacheStats = WorkflowEngineSingleton.instance.getCacheStats?.();
    return {
      initialized: true,
      createdAt: WorkflowEngineSingleton.createdAt?.toISOString() ?? null,
      cacheSize: cacheStats?.size ?? 0,
    };
  }

  /**
   * ⚠️ USAGE TESTS UNIQUEMENT.
   * Réinitialise l'instance singleton. NE PAS appeler en production —
   * casserait le cache et la cohérence d'état.
   */
  static resetForTests(): void {
    if (process.env.NODE_ENV !== "test") {
      throw new Error(
        "[BLOC 3] WorkflowEngineSingleton.resetForTests() interdit hors environnement de test",
      );
    }
    WorkflowEngineSingleton.instance = null;
    WorkflowEngineSingleton.createdAt = null;
  }
}
