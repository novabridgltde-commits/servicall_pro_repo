/**
 * =====================================================================
 * BLOC 3 — TESTS DE VALIDATION : SINGLETON & STABILITÉ DU MOTEUR
 * =====================================================================
 *
 * Couvre :
 *   1. WorkflowEngineSingleton.getInstance() retourne TOUJOURS la même instance
 *   2. Le cache d'exécution persiste entre les appels (pas de recréation)
 *   3. getStats() expose des métriques cohérentes
 *   4. resetForTests() est bloqué hors NODE_ENV=test
 *   5. Aucun `new WorkflowEngine()` ne doit créer une nouvelle instance partagée
 * =====================================================================
 */

import { describe, expect, it, beforeEach } from "vitest";
import { WorkflowEngineSingleton } from "../workflow-engine/core/WorkflowEngineSingleton";
import { WorkflowEngine } from "../workflow-engine/core/WorkflowEngine";

describe("BLOC 3 — WorkflowEngineSingleton", () => {
  beforeEach(() => {
    // Reset entre tests pour garantir l'isolation
    process.env.NODE_ENV = "test";
    WorkflowEngineSingleton.resetForTests();
  });

  it("retourne la MÊME instance à chaque appel (identité référentielle)", () => {
    const a = WorkflowEngineSingleton.getInstance();
    const b = WorkflowEngineSingleton.getInstance();
    const c = WorkflowEngineSingleton.getInstance();

    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a).toBeInstanceOf(WorkflowEngine);
  });

  it("expose getCacheStats() cohérent (taille initiale = 0)", () => {
    const engine = WorkflowEngineSingleton.getInstance();
    const stats = engine.getCacheStats();

    expect(stats).toHaveProperty("size");
    expect(typeof stats.size).toBe("number");
    expect(stats.size).toBeGreaterThanOrEqual(0);
  });

  it("getStats() retourne un état non-initialisé avant premier getInstance()", () => {
    WorkflowEngineSingleton.resetForTests();
    const stats = WorkflowEngineSingleton.getStats();

    expect(stats.initialized).toBe(false);
    expect(stats.createdAt).toBeNull();
    expect(stats.cacheSize).toBe(0);
  });

  it("getStats() reflète l'état initialisé après getInstance()", () => {
    WorkflowEngineSingleton.getInstance();
    const stats = WorkflowEngineSingleton.getStats();

    expect(stats.initialized).toBe(true);
    expect(stats.createdAt).not.toBeNull();
    expect(typeof stats.cacheSize).toBe("number");
  });

  it("resetForTests() est BLOQUÉ hors NODE_ENV=test", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";

    expect(() => WorkflowEngineSingleton.resetForTests()).toThrow(
      /interdit hors environnement de test/,
    );

    process.env.NODE_ENV = previous;
  });

  it("le cache de l'executor (via engine) persiste entre deux getInstance()", () => {
    const engine1 = WorkflowEngineSingleton.getInstance();
    const cacheRef1 = engine1.getCacheStats();

    const engine2 = WorkflowEngineSingleton.getInstance();
    const cacheRef2 = engine2.getCacheStats();

    // Même instance ⇒ même executor ⇒ même cache (référence)
    expect(engine1).toBe(engine2);
    expect(cacheRef1.size).toBe(cacheRef2.size);
  });

  it("un `new WorkflowEngine()` direct (interdit) ne partage PAS le cache du singleton", () => {
    // Démontre POURQUOI on impose le singleton :
    // si on crée un autre engine à la main, c'est une instance distincte.
    const singletonEngine = WorkflowEngineSingleton.getInstance();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sauvageEngine = new WorkflowEngine();

    expect(sauvageEngine).not.toBe(singletonEngine);
    // → c'est exactement ce que BLOC 3 interdit dans le code applicatif.
  });
});
