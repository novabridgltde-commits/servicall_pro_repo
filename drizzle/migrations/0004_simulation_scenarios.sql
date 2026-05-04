-- Migration 0004: Add simulation_scenarios table
CREATE TABLE IF NOT EXISTS simulation_scenarios (
  id VARCHAR(255) PRIMARY KEY,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  difficulty TEXT DEFAULT 'beginner',
  industry TEXT,
  customer_profile JSONB,
  objectives JSONB,
  success_criteria JSONB,
  script TEXT,
  is_default BOOLEAN DEFAULT FALSE,
  is_active BOOLEAN DEFAULT TRUE,
  usage_count INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_simulation_scenarios_tenant_id ON simulation_scenarios(tenant_id);
CREATE INDEX IF NOT EXISTS idx_simulation_scenarios_difficulty ON simulation_scenarios(difficulty);

-- Seed global default scenarios (tenant_id = NULL = available to all)
INSERT INTO simulation_scenarios (id, tenant_id, name, description, difficulty, is_default)
VALUES
  ('default-beginner-1', NULL, 'Client Intéressé - Débutant', 'Client ouvert et curieux', 'beginner', TRUE),
  ('default-inter-1', NULL, 'Client Hésitant - Intermédiaire', 'Client avec objections prix', 'intermediate', TRUE),
  ('default-adv-1', NULL, 'Client Hostile - Avancé', 'Client difficile, nombreuses objections', 'advanced', TRUE),
  ('default-exp-1', NULL, 'Négociation Contrat - Expert', 'Négociation complexe multi-objections', 'expert', TRUE)
ON CONFLICT (id) DO NOTHING;
