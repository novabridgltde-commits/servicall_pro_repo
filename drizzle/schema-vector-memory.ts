/**
 * SCHEMA — Vector Memory & Workflow Versioning
 * ✅ PHASE 3 — Tâche 3 & 4
 */
import {
  pgTable, integer, varchar, text, timestamp, json, index, customType
} from "drizzle-orm/pg-core";
import { tenants, prospects } from "./schema";

// Custom type pour pgvector (1536 dimensions pour OpenAI text-embedding-3-small)
const vector = customType<{ data: number[] }>({
  dataType() {
    return "vector(1536)";
  },
});

// ── Contact Vector Memory (RAG) ──────────────────────────────────────────────
export const contactVectorMemory = pgTable(
  "contact_vector_memory",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    prospectId: integer("prospect_id").notNull().references(() => prospects.id, { onDelete: "cascade" }),
    content: text("content").notNull(), // Le texte brut (ex: résumé d'appel)
    embedding: vector("embedding").notNull(), // Le vecteur associé
    metadata: json("metadata"), // Infos additionnelles (date, type d'interaction)
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    tenantIdIdx: index("vector_memory_tenant_id_idx").on(table.tenantId),
    prospectIdIdx: index("vector_memory_prospect_id_idx").on(table.prospectId),
  })
);

// ── Workflow Versions (Scenario Versioning) ──────────────────────────────────
export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    workflowId: integer("workflow_id").notNull(), // Référence à byok_workflows ou campaigns
    versionNumber: integer("version_number").notNull(),
    definition: json("definition").notNull(), // La structure du workflow à cet instant T
    changeLog: text("change_log"),
    createdBy: integer("created_by"), // ID de l'utilisateur
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    workflowIdx: index("workflow_versions_idx").on(table.workflowId),
    tenantWorkflowIdx: index("tenant_workflow_versions_idx").on(table.tenantId, table.workflowId),
  })
);
