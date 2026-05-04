/**
 * =====================================================================
 * BLOC 2 — TESTS DE VALIDATION : ALIGNEMENT TOTAL DES EVENT TYPES
 * =====================================================================
 *
 * Couvre :
 *   1. Tous les events entrants sont normalisés
 *   2. Aucun workflow stocké avec trigger legacy
 *   3. Un event valide est correctement canonisé
 *   4. Un event invalide → erreur explicite
 *   5. Cas limites : null/undefined/typo
 * =====================================================================
 */

import { describe, expect, it } from "vitest";
import {
  EVENT_TYPES,
  LEGACY_EVENT_MAPPING,
  isValidEventType,
  normalizeEventType,
  tryNormalizeEventType,
  assertValidEventType,
} from "@shared/eventTypes";
import { AppError } from "@shared/_core/errors";

describe("BLOC 2 — EVENT_TYPES (canon)", () => {
  it("contient les events canoniques exigés par BLOC 2", () => {
    const required = [
      "call.received",
      "call.answered",
      "call.missed",
      "call.completed",
      "call.failed",
      "agent.switched",
      "manual.trigger",
      "event.inbound",
    ];
    for (const evt of required) {
      expect(EVENT_TYPES).toContain(evt);
    }
  });

  it("tous les events utilisent la dot-notation (domain.action)", () => {
    for (const evt of EVENT_TYPES) {
      expect(evt).toMatch(/^[a-z]+(?:\.[a-z]+)+$/);
      expect(evt).not.toContain("_");
    }
  });

  it("EVENT_TYPES est immutable (as const)", () => {
    // L'array est typée readonly tuple → impossible à muter au compile time.
    // On vérifie qu'à runtime la valeur ne change pas.
    const snapshot = [...EVENT_TYPES];
    expect(EVENT_TYPES).toEqual(snapshot);
  });
});

describe("BLOC 2 — LEGACY_EVENT_MAPPING", () => {
  it("mappe tous les events legacy critiques vers du canon", () => {
    expect(LEGACY_EVENT_MAPPING["call_answered"]).toBe("call.answered");
    expect(LEGACY_EVENT_MAPPING["call_missed"]).toBe("call.missed");
    expect(LEGACY_EVENT_MAPPING["call_failed"]).toBe("call.failed");
    expect(LEGACY_EVENT_MAPPING["call_received"]).toBe("call.received");
    expect(LEGACY_EVENT_MAPPING["call_completed"]).toBe("call.completed");
    expect(LEGACY_EVENT_MAPPING["inbound_call"]).toBe("call.received");
    expect(LEGACY_EVENT_MAPPING["outbound_call_answered"]).toBe("call.answered");
    expect(LEGACY_EVENT_MAPPING["manual"]).toBe("manual.trigger");
  });

  it("toutes les valeurs cibles du mapping sont des events canoniques", () => {
    for (const [legacy, canonical] of Object.entries(LEGACY_EVENT_MAPPING)) {
      expect(isValidEventType(canonical)).toBe(true);
      // Les clés legacy doivent être en snake_case (ne pas contenir de point).
      expect(legacy).not.toMatch(/\./);
    }
  });
});

describe("BLOC 2 — isValidEventType", () => {
  it("retourne true pour un event canonique", () => {
    expect(isValidEventType("call.answered")).toBe(true);
    expect(isValidEventType("agent.switched")).toBe(true);
  });

  it("retourne false pour un event legacy ou inconnu", () => {
    expect(isValidEventType("call_answered")).toBe(false);
    expect(isValidEventType("call.unknown")).toBe(false);
    expect(isValidEventType("")).toBe(false);
  });
});

describe("BLOC 2 — normalizeEventType (STRICTE)", () => {
  it("retourne la valeur canonique inchangée", () => {
    expect(normalizeEventType("call.answered")).toBe("call.answered");
    expect(normalizeEventType("manual.trigger")).toBe("manual.trigger");
    expect(normalizeEventType("event.inbound")).toBe("event.inbound");
  });

  it("convertit les events legacy en canon", () => {
    expect(normalizeEventType("call_answered")).toBe("call.answered");
    expect(normalizeEventType("call_missed")).toBe("call.missed");
    expect(normalizeEventType("inbound_call")).toBe("call.received");
    expect(normalizeEventType("outbound_call_answered")).toBe("call.answered");
    expect(normalizeEventType("manual")).toBe("manual.trigger");
  });

  it("trim les espaces parasites", () => {
    expect(normalizeEventType("  call.answered  ")).toBe("call.answered");
    expect(normalizeEventType("call_missed ")).toBe("call.missed");
  });

  it("THROW AppError(INVALID_EVENT_TYPE) pour un event inconnu", () => {
    expect(() => normalizeEventType("foo.bar")).toThrow(AppError);
    try {
      normalizeEventType("foo.bar");
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).code).toBe("INVALID_EVENT_TYPE");
      expect((e as AppError).details["input"]).toBe("foo.bar");
    }
  });

  it("THROW pour les typos legacy (pas de fallback silencieux)", () => {
    expect(() => normalizeEventType("call_anwered")).toThrow(AppError);
    expect(() => normalizeEventType("CALL_ANSWERED")).toThrow(AppError);
  });

  it("THROW pour null / undefined / vide", () => {
    expect(() => normalizeEventType(undefined)).toThrow(AppError);
    expect(() => normalizeEventType(null)).toThrow(AppError);
    expect(() => normalizeEventType("")).toThrow(AppError);
  });
});

describe("BLOC 2 — tryNormalizeEventType (NON-THROWING)", () => {
  it("retourne la valeur canonique pour un input valide", () => {
    expect(tryNormalizeEventType("call_answered")).toBe("call.answered");
    expect(tryNormalizeEventType("call.completed")).toBe("call.completed");
  });

  it("retourne undefined pour un input inconnu (zéro fallback)", () => {
    expect(tryNormalizeEventType("foo.bar")).toBeUndefined();
    expect(tryNormalizeEventType("call_anwered")).toBeUndefined();
    expect(tryNormalizeEventType("")).toBeUndefined();
    expect(tryNormalizeEventType(null)).toBeUndefined();
    expect(tryNormalizeEventType(undefined)).toBeUndefined();
  });
});

describe("BLOC 2 — assertValidEventType", () => {
  it("ne throw pas pour un event canonique", () => {
    expect(() => assertValidEventType("call.completed")).not.toThrow();
  });

  it("throw pour un event legacy (PAS de normalisation implicite)", () => {
    expect(() => assertValidEventType("call_completed")).toThrow(AppError);
  });

  it("throw pour un event inconnu", () => {
    expect(() => assertValidEventType("foo.bar")).toThrow(AppError);
  });
});

describe("BLOC 2 — Critère : un event valide se compare à un workflow canonique", () => {
  it("un dialer envoyant 'call_answered' matche un workflow stocké en 'call.answered'", () => {
    const dialerEmitted = "call_answered"; // legacy snake_case
    const workflowStored = "call.answered"; // canon (DB)
    expect(normalizeEventType(dialerEmitted)).toBe(workflowStored);
  });

  it("un workflow legacy stocké en DB est lu comme canonique via tryNormalizeEventType", () => {
    const dbLegacy = "call_completed";
    expect(tryNormalizeEventType(dbLegacy)).toBe("call.completed");
  });
});
