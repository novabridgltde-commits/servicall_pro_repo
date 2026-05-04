/**
 * CENTRALIZED SERVICE TYPES
 * Définition des interfaces et types partagés pour les services
 *
 * ✅ FIX #7 — Les types WorkflowAction, WorkflowContext, WorkflowExecutionResult,
 * WorkflowStepLog et WorkflowActionType ont été supprimés de ce fichier.
 * Ils dupliquaient ACTION_TYPES de shared/workflow/action-types.ts et
 * étaient uniquement utilisés par realtimeWorkflowService (supprimé).
 * Utiliser les types de server/workflow-engine/types.ts à la place.
 */


// ============================================
// COMMON TYPES
// ============================================

export interface PaginationParams {
  limit?: number;
  offset?: number;
}

export interface SearchParams extends PaginationParams {
  query?: string;
}

// ============================================
// BUSINESS KNOWLEDGE TYPES
// ============================================

export interface BusinessEntityFilter {
  type?: string;
  isActive?: boolean;
  searchTerm?: string;
}

export interface BusinessEntityCreate {
  tenantId: number;
  type: string;
  title: string;
  description?: string;
  price?: number;
  vatRate?: number;
  availabilityJson?: Record<string, unknown>;
  metadataJson?: Record<string, unknown>;
  isActive?: boolean;
}

export interface BusinessEntityUpdate {
  type?: string;
  title?: string;
  description?: string;
  price?: number;
  vatRate?: number;
  availabilityJson?: Record<string, unknown>;
  metadataJson?: Record<string, unknown>;
  isActive?: boolean;
}

// ============================================
// LOGGING & MONITORING TYPES
// ============================================

export interface LogContext {
  id?: string;
  severity?: "low" | "medium" | "high" | "critical";
  correlationId?: string;
  tenantId?: number | null;
  userId?: number | null;
  module?: "API" | "DB" | "AUTH" | "WORKFLOW" | "TWILIO" | "IA" | "SYSTEM" | "AUDIT";
  [key: string]: unknown;
}
