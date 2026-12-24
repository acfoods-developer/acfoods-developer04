-- 0004_performance_indexes.sql
-- High-traffic composite indexes for scale, filtering, and automated hygiene cleanup

CREATE INDEX IF NOT EXISTS idx_transfers_from_created ON transfers(from_warehouse_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_to_created ON transfers(to_warehouse_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_driver_created ON transfers(driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_status_created ON transfers(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_movements_from_at ON movements(from_warehouse_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_movements_to_at ON movements(to_warehouse_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_movements_type_at ON movements(type, at DESC);
CREATE INDEX IF NOT EXISTS idx_movements_transfer ON movements(transfer_id);

CREATE INDEX IF NOT EXISTS idx_photos_transfer_taken ON photos(transfer_id, taken_at ASC);
CREATE INDEX IF NOT EXISTS idx_photos_orphan_cleanup ON photos(taken_at) WHERE transfer_id IS NULL AND movement_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_login_attempts_window ON login_attempts(window_start);
