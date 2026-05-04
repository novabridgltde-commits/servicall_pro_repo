/**
 * =====================================================================
 * BLOC 0 — CONTRAT INCOMINGEVENT (SOURCE DE VÉRITÉ UNIQUE)
 * =====================================================================
 *
 * Ce module définit :
 *   1. Le type strict `IncomingEvent`
 *   2. Le schéma Zod unique `IncomingEventSchema`
 *   3. La fonction de création unique `createIncomingEvent`
 *
 * RÈGLES :
 *   - Aucune validation locale ailleurs
 *   - Aucun cast `as Record<string, unknown>` / `as unknown` toléré
 *   - Aucun champ optionnel critique
 *   - Aucun fallback silencieux
 * =====================================================================
 */

import { z } from "zod";
import { randomUUID } from "crypto";
import { Channel } from "../types";

// ---------------------------------------------------------------------
// 1. SCHEMA ZOD UNIQUE
// ---------------------------------------------------------------------

export const IncomingEventStatusSchema = z.enum(["pending", "processed", "failed"]);
export type IncomingEventStatus = z.infer<typeof IncomingEventStatusSchema>;

export const IncomingEventMetadataSchema = z.object({
  triggerType: z.string().min(1, "metadata.triggerType est obligatoire"),
  source: z.string().min(1, "metadata.source est obligatoire"),
  userId: z.number().int().positive("metadata.userId doit être un entier positif"),
});

export type IncomingEventMetadata = z.infer<typeof IncomingEventMetadataSchema>;

export const IncomingEventSchema = z.object({
  id: z.string().min(1, "id est obligatoire"),
  type: z.string().min(1, "type est obligatoire"),
  channel: z.nativeEnum(Channel),
  tenant_id: z.number().int().positive("tenant_id doit être un entier positif"),

  source: z.string(),
  destination: z.string(),

  data: z.record(z.unknown()),

  metadata: IncomingEventMetadataSchema,

  status: IncomingEventStatusSchema,
  created_at: z.date(),
});

// ---------------------------------------------------------------------
// 2. TYPE STRICT (déduit du schéma — source unique)
// ---------------------------------------------------------------------

export type IncomingEvent = z.infer<typeof IncomingEventSchema>;

// ---------------------------------------------------------------------
// 3. FONCTION DE CRÉATION UNIQUE
// ---------------------------------------------------------------------

export interface CreateIncomingEventParams {
  /** Optionnel — généré automatiquement si absent */
  id?: string;
  type: string;
  channel: Channel;
  tenant_id: number;

  source: string;
  destination: string;

  data: Record<string, unknown>;

  metadata: {
    triggerType: string;
    source: string;
    userId: number;
  };

  /** Optionnel — défaut "pending" */
  status?: IncomingEventStatus;
  /** Optionnel — défaut new Date() */
  created_at?: Date;
}

/**
 * Crée et VALIDE un IncomingEvent.
 * C'est la SEULE manière autorisée de produire un IncomingEvent.
 *
 * @throws ZodError si le contrat n'est pas respecté
 */
export function createIncomingEvent(params: CreateIncomingEventParams): IncomingEvent {
  const candidate = {
    id: params.id ?? randomUUID(),
    type: params.type,
    channel: params.channel,
    tenant_id: params.tenant_id,
    source: params.source,
    destination: params.destination,
    data: params.data,
    metadata: {
      triggerType: params.metadata.triggerType,
      source: params.metadata.source,
      userId: params.metadata.userId,
    },
    status: params.status ?? "pending",
    created_at: params.created_at ?? new Date(),
  };

  // Validation stricte — pas de fallback silencieux
  return IncomingEventSchema.parse(candidate);
}

/**
 * Parse / valide un payload arbitraire en IncomingEvent.
 * Utilisé pour la réhydratation (dead letters, queues, etc.).
 *
 * @throws ZodError si le payload n'est pas conforme
 */
export function parseIncomingEvent(payload: unknown): IncomingEvent {
  return IncomingEventSchema.parse(payload);
}
