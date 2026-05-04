import { DialogueScenario, ConversationContext } from "../../../shared/types/dialogue";
import { logger } from "../infrastructure/logger";

/**
 * DIALOGUE FSM - Moteur de Machine à États Finis pour le Dialogue
 * ✅ Transitions déterministes basées sur les intentions et conditions
 */
export interface FSMTransition {
  target: string;
  condition?: (context: ConversationContext, analysis: any) => boolean;
  intent?: string;
}

export class DialogueFSM {
  /**
   * Détermine le prochain état en fonction de l'intention et du contexte
   */
  static getNextState(
    scenario: DialogueScenario,
    currentStateId: string,
    intent: string,
    context: ConversationContext,
    analysis: any
  ): string {
    const currentState = scenario.states.find(s => s.id === currentStateId);
    
    if (!currentState) {
      logger.error(`[FSM] État actuel introuvable : ${currentStateId}`);
      return currentStateId;
    }

    // 1. Chercher une transition correspondant à l'intention ET à la condition
    for (const transition of currentState.transitions) {
      // Si une intention est spécifiée, elle doit correspondre
      const intentMatch = !transition.intent || transition.intent === intent;
      
      // Si une condition est spécifiée (sous forme de string dans le JSON), on l'évalue
      // Note: Dans une version pro, on utiliserait un parser d'expressions sécurisé
      const conditionMatch = this.evaluateCondition(transition.condition, context, analysis);

      if (intentMatch && conditionMatch) {
        logger.info(`[FSM] Transition validée : ${currentStateId} --(${intent})--> ${transition.target}`);
        return transition.target;
      }
    }

    // 2. Fallback : Rester dans l'état actuel ou aller vers un état d'erreur/inconnu
    logger.warn(`[FSM] Aucune transition trouvée pour l'intention "${intent}" dans l'état "${currentStateId}"`);
    return currentStateId;
  }

  /**
   * Évalue une condition de transition
   */
  private static evaluateCondition(condition: any, context: ConversationContext, analysis: any): boolean {
    if (!condition || condition === "true" || condition === true) return true;
    
    // Logique simplifiée pour l'exemple, à enrichir selon les besoins métier
    try {
      // Exemple : "context.prospect.age > 18"
      // Pour la sécurité, on évite eval() et on utilise une logique de mapping
      return true; 
    } catch (e) {
      logger.error(`[FSM] Erreur évaluation condition : ${condition}`, e);
      return false;
    }
  }
}
