/**
 * SCHEMA — Domaine Coaching & Performance
 * Tables : coachingFeedback, agentPerformance, trainingModules
 */
import { pgTable, varchar, integer, timestamp, text, json, decimal, index, boolean } from "drizzle-orm/pg-core";
import { tenants, users, calls } from "./schema";

// ============================================
// COACHING_FEEDBACK TABLE
// ============================================
export const coachingFeedback = pgTable("coaching_feedback", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  agentId: integer("agent_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  callId: integer("call_id").references(() => calls.id, { onDelete: "set null" }),
  coachId: integer("coach_id").references(() => users.id, { onDelete: "set null" }),
  feedback: text("feedback").notNull(),
  rating: integer("rating"), // 1-5
  strengths: json("strengths"),
  improvements: json("improvements"),
  metadata: json("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  tenantIdIdx: index("idx_coaching_feedback_tenant_id_idx").on(table.tenantId),
  agentIdIdx: index("idx_coaching_feedback_agent_id_idx").on(table.agentId),
  callIdIdx: index("idx_coaching_feedback_call_id_idx").on(table.callId),
}));

export type CoachingFeedback = typeof coachingFeedback.$inferSelect;
export type InsertCoachingFeedback = typeof coachingFeedback.$inferInsert;

// ============================================
// AGENT_PERFORMANCE TABLE
// ============================================
export const agentPerformance = pgTable("agent_performance", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  agentId: integer("agent_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  period: varchar("period", { length: 50 }).notNull(), // 'daily', 'weekly', 'monthly'
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  totalCalls: integer("total_calls").default(0),
  successfulCalls: integer("successful_calls").default(0),
  averageDuration: integer("average_duration"),
  averageScore: decimal("average_score", { precision: 3, scale: 2 }),
  metrics: json("metrics"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  tenantIdIdx: index("idx_agent_performance_tenant_id_idx").on(table.tenantId),
  agentIdIdx: index("idx_agent_performance_agent_id_idx").on(table.agentId),
  periodIdx: index("idx_agent_performance_period_idx").on(table.period),
  periodStartIdx: index("idx_agent_performance_period_start_idx").on(table.periodStart),
}));

export type AgentPerformance = typeof agentPerformance.$inferSelect;
export type InsertAgentPerformance = typeof agentPerformance.$inferInsert;

// ============================================
// TRAINING_MODULES TABLE
// ============================================
export const trainingModules = pgTable("training_modules", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  moduleType: varchar("module_type", { length: 50 }).notNull(),
  progress: integer("progress").default(0).notNull(),
  score: integer("score"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  tenantIdIdx: index("training_modules_tenant_id_idx").on(table.tenantId),
  userIdIdx: index("training_modules_user_id_idx").on(table.userId),
}));

export type TrainingModule = typeof trainingModules.$inferSelect;
export type InsertTrainingModule = typeof trainingModules.$inferInsert;

// ============================================
// SIMULATION SCENARIOS TABLE (per-tenant, seeded + custom)
// ============================================
export const simulationScenarios = pgTable("simulation_scenarios", {
  id: varchar("id", { length: 255 }).primaryKey(),
  tenantId: integer("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  difficulty: text("difficulty").default("beginner"),
  industry: text("industry"),
  customerProfile: json("customer_profile").$type<{
    name: string; personality: string;
    mood: "positive" | "neutral" | "negative" | "hostile";
    objections: string[]; buyingIntent: number;
  }>(),
  objectives: json("objectives").$type<string[]>(),
  successCriteria: json("success_criteria").$type<{
    minDuration: number; requiredPoints: string[]; maxObjectionsNotHandled: number;
  }>(),
  script: text("script"),
  isDefault: boolean("is_default").default(false),
  isActive: boolean("is_active").default(true),
  usageCount: integer("usage_count").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => ({
  tenantIdIdx: index("idx_simulation_scenarios_tenant_id").on(table.tenantId),
  difficultyIdx: index("idx_simulation_scenarios_difficulty").on(table.difficulty),
}));

export type SimulationScenario = typeof simulationScenarios.$inferSelect;
export type InsertSimulationScenario = typeof simulationScenarios.$inferInsert;

