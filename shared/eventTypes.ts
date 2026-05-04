/**
 * =====================================================================
 * shared/eventTypes.ts — SERVICALL V8
 * BLOC 2 — ALIGNEMENT TOTAL DES EVENT TYPES
 * =====================================================================
 *
 * SOURCE DE VÉRITÉ UNIQUE pour TOUS les events / triggers du système.
 *
 * RÈGLE ABSOLUE : Format canonique = `domain.action` (dot notation).
 *
 * Tout event entrant DOIT passer par `normalizeEventType()` AVANT :
 *   - toute exécution de workflow
 *   - toute persistance DB
 *   - toute comparaison de string
 *
 * INTERDICTIONS :
 *   ❌ comparer des strings d'event brutes
 *   ❌ utiliser plusieurs formats
 *   ❌ fallback silencieux
 *   ❌ accepter un event inconnu
 *   ❌ normalisation locale dupliquée
 * =====================================================================
 */

import { AppError } from "./_core/errors";

// ---------------------------------------------------------------------
// 1. SOURCE UNIQUE — EVENT_TYPES (CANON)
// ---------------------------------------------------------------------
//
// Tout nouvel event DOIT être ajouté ici en dot notation.
// L'ordre n'a pas d'importance fonctionnelle, mais on regroupe par domaine
// pour faciliter la maintenance.
// ---------------------------------------------------------------------

export const EVENT_TYPES = [
  // --- Domaine call -------------------------------------------------
  "call.received",
  "call.answered",
  "call.missed",
  "call.completed",
  "call.failed",

  // --- Domaine agent ------------------------------------------------
  "agent.switched",

  // --- Domaine manuel / inbound générique ---------------------------
  "manual.trigger",
  "event.inbound",

  // --- Domaine live call (legacy still used by liveCallTriggerService)
  "live.call.started",

  // --- Domaine prospect ---------------------------------------------
  "prospect.created",

  // --- Domaine appointment ------------------------------------------
  "appointment.scheduled",

  // --- Domaine messaging --------------------------------------------
  "whatsapp.message.received",
  "sms.received",

  // --- Domaine order / payment --------------------------------------
  "order.created",
  "payment.completed",
] as const;

export type EventType = typeof EVENT_TYPES[number];

// ---------------------------------------------------------------------
// 2. MAPPING LEGACY (snake_case / alias historiques -> canon)
// ---------------------------------------------------------------------
//
// Ce mapping est OBLIGATOIRE et exhaustif. Toute clé connue du système
// (Dialer, blueprints anciens, clients tiers, webhooks legacy) DOIT y figurer.
// ---------------------------------------------------------------------

export const LEGACY_EVENT_MAPPING: Record<string, EventType> = {
  // --- Call ---------------------------------------------------------
  call_received: "call.received",
  call_answered: "call.answered",
  call_missed: "call.missed",
  call_completed: "call.completed",
  call_failed: "call.failed",

  // --- Aliases inbound / outbound ----------------------------------
  inbound_call: "call.received",
  outbound_call: "call.completed",
  outbound_call_answered: "call.answered",
  outbound_call_failed: "call.failed",
  outbound_call_missed: "call.missed",
  incoming_call: "call.received",
  outgoing_call: "call.completed",

  // --- Agent --------------------------------------------------------
  agent_switched: "agent.switched",
  agent_switch: "agent.switched",
  agent_handover: "agent.switched",

  // --- Manuel / inbound générique ----------------------------------
  manual: "manual.trigger",
  manual_trigger: "manual.trigger",
  manual_run: "manual.trigger",
  inbound: "event.inbound",
  event_inbound: "event.inbound",

  // --- Live call ----------------------------------------------------
  live_call_started: "live.call.started",

  // --- Prospect -----------------------------------------------------
  prospect_created: "prospect.created",

  // --- Appointment --------------------------------------------------
  appointment_scheduled: "appointment.scheduled",

  // --- Messaging ----------------------------------------------------
  whatsapp_message_received: "whatsapp.message.received",
  whatsapp_received: "whatsapp.message.received",
  sms_received: "sms.received",

  // --- Order / Payment ---------------------------------------------
  order_created: "order.created",
  payment_completed: "payment.completed",
};

// ---------------------------------------------------------------------
// 3. TYPE GUARD
// ---------------------------------------------------------------------

/**
 * Vrai si la string est DÉJÀ un event canonique.
 * N'effectue AUCUNE conversion.
 */
export function isValidEventType(event: string): event is EventType {
  return (EVENT_TYPES as readonly string[]).includes(event);
}

// ---------------------------------------------------------------------
// 4. NORMALISATION CENTRALISÉE — UNIQUE FONCTION AUTORISÉE
// ---------------------------------------------------------------------

/**
 * Convertit un event entrant (canonique OU legacy) en un event canonique.
 *
 * Comportement :
 *   1. Si l'input est déjà canonique → retourné tel quel.
 *   2. Sinon, on tente le mapping legacy.
 *   3. Si après mapping le résultat n'est PAS canonique → AppError.
 *
 * @throws {AppError} INVALID_EVENT_TYPE — si l'event est inconnu (pas de fallback)
 */
export function normalizeEventType(input: string | undefined | null): EventType {
  if (input === undefined || input === null || input === "") {
    throw new AppError(
      "INVALID_EVENT_TYPE",
      `Event type manquant : reçu "${String(input)}"`,
      { details: { input } },
    );
  }

  const trimmed = String(input).trim();

  // 1. Cas canonique direct
  if (isValidEventType(trimmed)) {
    return trimmed;
  }

  // 2. Mapping legacy explicite
  const mapped = LEGACY_EVENT_MAPPING[trimmed];
  if (mapped && isValidEventType(mapped)) {
    return mapped;
  }

  // 3. Inconnu → ERREUR (pas de fallback silencieux)
  throw new AppError(
    "INVALID_EVENT_TYPE",
    `Event type inconnu : "${trimmed}". Aucun match canonique ni legacy.`,
    {
      details: {
        input: trimmed,
        normalized: mapped ?? null,
        canonicalEvents: EVENT_TYPES,
      },
    },
  );
}

/**
 * Variante "safe" : ne throw pas, retourne `undefined` si inconnu.
 *
 * À UTILISER UNIQUEMENT en lecture/affichage (UI, logs, mapping DB de
 * workflows existants potentiellement corrompus).
 *
 * En aucun cas dans le pipeline d'exécution (executeWorkflow,
 * createIncomingEvent, persistance d'un nouveau workflow).
 */
export function tryNormalizeEventType(input: string | undefined | null): EventType | undefined {
  if (input === undefined || input === null || input === "") {
    return undefined;
  }
  const trimmed = String(input).trim();
  if (isValidEventType(trimmed)) return trimmed;
  const mapped = LEGACY_EVENT_MAPPING[trimmed];
  return mapped && isValidEventType(mapped) ? mapped : undefined;
}

/**
 * Assertion : valide qu'une string est un event canonique connu.
 * Pratique pour les validations de payload (DTO, router, persistance).
 *
 * @throws {AppError} INVALID_EVENT_TYPE
 */
export function assertValidEventType(event: string): asserts event is EventType {
  if (!isValidEventType(event)) {
    throw new AppError(
      "INVALID_EVENT_TYPE",
      `Event type non canonique : "${event}". Utiliser normalizeEventType() avant assertion.`,
      { details: { event, canonicalEvents: EVENT_TYPES } },
    );
  }
}
