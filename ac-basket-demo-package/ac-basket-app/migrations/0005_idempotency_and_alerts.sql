-- 0005_idempotency_and_alerts.sql
-- Adds idempotency key tracking on movements for offline damage / bucket-move deduplication

ALTER TABLE movements ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_movements_idem ON movements(idempotency_key) WHERE idempotency_key IS NOT NULL;
