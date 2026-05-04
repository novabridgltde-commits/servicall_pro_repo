-- ✅ MIGRATION 0005 — Garantie d'unicité de orders.order_number (idempotence multi-instance)
-- Ajoutée pour la correction WhatsApp create_order : la génération déterministe
-- d'orderNumber (WA-XXXXXXXXXXXX) doit être verrouillée au niveau base afin
-- d'empêcher toute insertion concurrente sur plusieurs instances applicatives.
--
-- L'index est créé en mode IF NOT EXISTS car il existe déjà via la contrainte
-- UNIQUE déclarée dans drizzle/schema-billing.ts (idx_orders_order_number_idx_unique).
-- Cette migration est donc défensive : elle garantit la présence de l'index
-- même sur des bases historiques où la contrainte aurait pu être supprimée.

CREATE UNIQUE INDEX IF NOT EXISTS "idx_orders_order_number_idx_unique"
  ON "orders" ("order_number");
