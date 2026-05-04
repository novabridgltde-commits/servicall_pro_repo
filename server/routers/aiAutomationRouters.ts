/**
 * AI Automation Router — V11.3 (DOUBLONS REMOVED)
 *
 * ✅ FIX #1/#2/#3 — Suppression des doublons de routers.
 * Ce groupe ne contient plus que les routers UNIQUEMENT liés à l'automatisation IA.
 *
 * Routers déplacés vers leurs groupes canoniques :
 *  - aiRouter        → mounted at appRouter.ai (top-level)
 *  - leadScoring/callScoring/leadExtraction/b2cLeadExtraction → leadAndScoringRouter
 *  - agentSwitch/industryConfig/industry/report/roi/servicallV3 → agentAndIndustryRouter
 *
 * Cela évite les collisions de types tRPC (useContext collides with built-in)
 * causées par le double montage des mêmes routers.
 */
import { router } from "../_core/trpc";
import { workflowRouter }            from "./workflowRouter";
import { workflowEngineRouter }      from "./workflowEngineRouter";
import { workflowBuilderRouter }     from "./workflowBuilderRouter";
import { realtimeWorkflowRouter }    from "./realtimeWorkflowRouter";
import { dialogueRouter }            from "./dialogueRouter";
import { coachingRouter }            from "./coachingRouter";
import { aiMemoryRouter }            from "./aiMemoryRouter";
import { aiSuggestionsRouter }       from "./aiSuggestionsRouter";
import { copilotRouter }             from "./copilotRouter";
import { recruitmentRouter }         from "./recruitmentRouter";
import { recruitmentEnhancedRouter } from "./recruitmentEnhancedRouter";
import { blueprintMarketplaceRouter } from "./blueprintMarketplaceRouter";

export const aiAutomationRouter = router({
  workflows:           workflowRouter,
  workflowEngine:      workflowEngineRouter,
  workflowBuilder:     workflowBuilderRouter,
  realtimeWorkflow:    realtimeWorkflowRouter,
  dialogue:            dialogueRouter,
  coaching:            coachingRouter,
  aiMemory:            aiMemoryRouter,
  aiSuggestions:       aiSuggestionsRouter,
  copilot:             copilotRouter,
  recruitment:         recruitmentRouter,
  recruitmentEnhanced: recruitmentEnhancedRouter,
  blueprintMarketplace: blueprintMarketplaceRouter,
});
