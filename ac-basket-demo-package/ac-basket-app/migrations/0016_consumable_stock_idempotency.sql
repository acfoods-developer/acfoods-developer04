-- 0016_consumable_stock_idempotency.sql
-- Adds per-actor idempotency_key and request_fingerprint to consumable_stock_logs.

ALTER TABLE consumable_stock_logs ADD COLUMN idempotency_key TEXT;
ALTER TABLE consumable_stock_logs ADD COLUMN request_fingerprint TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_consumable_stock_logs_actor_request
  ON consumable_stock_logs(actor_id, idempotency_key);
