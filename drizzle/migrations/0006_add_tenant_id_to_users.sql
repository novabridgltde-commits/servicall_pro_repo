-- ✅ FIX CTO V11.2 : Ajout de la colonne tenant_id sur la table users.
-- Absente de la migration 0000, causait un crash lors du login.
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "tenant_id" integer REFERENCES "tenants"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_tenant_id_idx" ON "users"("tenant_id");
