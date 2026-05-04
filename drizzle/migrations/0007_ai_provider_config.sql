-- ✅ Migration 0007 : Configuration multi-provider AI par tenant
-- Supporte OpenAI et Claude (Anthropic) avec basculement auto/manuel

-- Table de configuration des providers AI par tenant
CREATE TABLE IF NOT EXISTS "tenant_ai_providers" (
  "id"              serial PRIMARY KEY,
  "tenant_id"       integer NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "provider"        varchar(20) NOT NULL CHECK (provider IN ('openai', 'claude')),
  "is_active"       boolean NOT NULL DEFAULT true,
  "priority"        integer NOT NULL DEFAULT 1,  -- 1 = primaire, 2 = secondaire
  "model"           varchar(100),                -- ex: gpt-4o, claude-sonnet-4-5
  "created_at"      timestamp NOT NULL DEFAULT NOW(),
  "updated_at"      timestamp NOT NULL DEFAULT NOW(),
  UNIQUE ("tenant_id", "provider")
);
--> statement-breakpoint

-- Configuration du basculement automatique par tenant
CREATE TABLE IF NOT EXISTS "tenant_ai_failover_config" (
  "id"                      serial PRIMARY KEY,
  "tenant_id"               integer NOT NULL UNIQUE REFERENCES "tenants"("id") ON DELETE CASCADE,
  "mode"                    varchar(20) NOT NULL DEFAULT 'manual'
                              CHECK (mode IN ('manual', 'auto', 'disabled')),
  "active_provider"         varchar(20) NOT NULL DEFAULT 'openai'
                              CHECK (active_provider IN ('openai', 'claude')),
  "auto_threshold_errors"   integer NOT NULL DEFAULT 3,   -- nb erreurs avant bascule auto
  "auto_window_seconds"     integer NOT NULL DEFAULT 60,  -- fenêtre de comptage des erreurs
  "auto_cooldown_seconds"   integer NOT NULL DEFAULT 300, -- délai avant retour au primaire
  "last_failover_at"        timestamp,
  "created_at"              timestamp NOT NULL DEFAULT NOW(),
  "updated_at"              timestamp NOT NULL DEFAULT NOW()
);
--> statement-breakpoint

-- Index RLS
CREATE INDEX IF NOT EXISTS "tenant_ai_providers_tenant_idx" ON "tenant_ai_providers"("tenant_id");
CREATE INDEX IF NOT EXISTS "tenant_ai_failover_tenant_idx" ON "tenant_ai_failover_config"("tenant_id");
--> statement-breakpoint

-- RLS policies
ALTER TABLE "tenant_ai_providers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_ai_failover_config" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant_ai_providers_isolation" ON "tenant_ai_providers"
  USING (tenant_id::text = current_setting('app.tenant_id', true));

CREATE POLICY "tenant_ai_failover_isolation" ON "tenant_ai_failover_config"
  USING (tenant_id::text = current_setting('app.tenant_id', true));
