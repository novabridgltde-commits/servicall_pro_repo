import { router } from "./_core/trpc";
/**
 * ✅ V11.3 — NAMESPACE STRATEGY (DOUBLONS REMOVED)
 * - trpc.core.*          : auth, user, tenant, security, teamManager, system
 * - trpc.ai.*            : aiRouter (rôles IA + chat)
 * - trpc.aiAutomation.*  : workflow, workflowEngine, workflowBuilder, dialogue, coaching, copilot, recruitment, blueprintMarketplace
 * - trpc.communication.* : calls, messaging, whatsapp, softphone, etc.
 * - trpc.business.*      : prospects, appointments, invoices, etc.
 * - trpc.billingLegal.*  : billing, invoice, order, payment, rgpd
 * - trpc.agentAndIndustry.* : agentSwitch, industryConfig, industry, report, roi, servicallV3, webhook, blueprintMarketplace
 * - trpc.leadAndScoring.* : leadScoring, callScoring, leadExtraction, b2cLeadExtraction
 *
 * ✅ FIX #1/#2/#3 — Plus aucun router individuel n'est monté à la fois en top-level
 * ET dans un groupe. Chaque router a UN seul chemin d'accès canonique.
 * Tous les appels client DOIVENT utiliser ce namespace.
 */

// Import des sous-groupes de routeurs (sources de vérité)
import { coreRouter } from "./routers/coreRouters";
import { communicationRouter } from "./routers/communicationRouters";
import { businessRouter } from "./routers/businessRouters";
import { aiAutomationRouter } from "./routers/aiAutomationRouters";
import { billingLegalRouter } from "./routers/billingLegalRouters";
import { aiRouter } from "./routers/aiRouter";
import { agentAndIndustryRouter } from "./routers/agentAndIndustryRouters";
import { leadAndScoringRouter } from "./routers/leadAndScoringRouters";

// Routeurs autonomes (pas dans un groupe)
import { documentRouter } from "./routers/documentRouter";
import { predictiveRouter } from "./routers/predictiveRouter";
import { commandValidationRouter } from "./routers/commandValidationRouter";
import { healthRouter } from "./routers/healthRouter";
import { contactRouter } from "./routers/contactRouter";
import { socialRouter } from "./routers/socialRouter";
import { byokRouter } from "./routers/byokRouter";
import { aiProviderRouter } from "./routers/aiProviderRouter";
import { servicesRouter } from "./routers/servicesRouter";

// Procedures re-export pour compatibilité
import { tenantProcedure, managerProcedure, adminProcedure } from "./procedures";
export { tenantProcedure, managerProcedure, adminProcedure };

export const appRouter = router({
  // Sous-groupes de routeurs principaux
  core:             coreRouter,
  ai:               aiRouter,
  communication:    communicationRouter,
  business:         businessRouter,
  aiAutomation:     aiAutomationRouter,
  billingLegal:     billingLegalRouter,
  agentAndIndustry: agentAndIndustryRouter,
  leadAndScoring:   leadAndScoringRouter,

  // Routeurs autonomes
  documents:         documentRouter,
  predictive:        predictiveRouter,
  commandValidation: commandValidationRouter,
  health:            healthRouter,
  contact:           contactRouter,
  social:            socialRouter,
  byok:              byokRouter,
  aiProvider:        aiProviderRouter,
  services:          servicesRouter,
});

/**
 * AppRouter type — inféré directement depuis typeof appRouter.
 */
export type AppRouter = typeof appRouter;

// Export createCaller pour les tests
export const createCaller = appRouter.createCaller;
