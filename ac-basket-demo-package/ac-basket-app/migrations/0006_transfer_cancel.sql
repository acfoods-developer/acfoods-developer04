-- 0006_transfer_cancel.sql
-- Adds 'cancelled' status and audit metadata on transfers while preserving all photos and movements.
-- Snapshots and cleanly detaches child references (photos, movements) before rebuilding transfers
-- so D1/SQLite never fires ON DELETE CASCADE or hits deferred/restrict FK rollback errors on populated DBs.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE _bak_photos AS SELECT * FROM photos WHERE transfer_id IS NOT NULL;
CREATE TABLE _bak_movements AS SELECT id, transfer_id FROM movements WHERE transfer_id IS NOT NULL;

DELETE FROM photos WHERE transfer_id IS NOT NULL;
UPDATE movements SET transfer_id = NULL WHERE transfer_id IS NOT NULL;

CREATE TABLE transfers_new (
  id TEXT PRIMARY KEY,
  from_warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  to_warehouse_id TEXT REFERENCES warehouses(id),
  vehicle_id TEXT REFERENCES vehicles(id),
  vehicle_label TEXT NOT NULL,
  driver_id TEXT NOT NULL REFERENCES users(id),
  driver_name TEXT NOT NULL,
  bucket TEXT NOT NULL DEFAULT 'inUse' CHECK (bucket IN ('inUse', 'empty')),
  status TEXT NOT NULL CHECK (status IN ('transit', 'mgr', 'received', 'diff', 'resolved', 'cancelled')),
  pick_qty INTEGER NOT NULL CHECK (pick_qty >= 1),
  deliv_qty INTEGER CHECK (deliv_qty >= 0),
  recv_qty INTEGER CHECK (recv_qty >= 0),
  recv_by_id TEXT REFERENCES users(id),
  recv_by_name TEXT,
  recv_note TEXT NOT NULL DEFAULT '',
  notify_driver INTEGER NOT NULL DEFAULT 0,
  driver_ack INTEGER NOT NULL DEFAULT 0,
  driver_ack_at INTEGER,
  resolution TEXT CHECK (resolution IN ('found', 'damaged', 'lost')),
  resolution_note TEXT NOT NULL DEFAULT '',
  resolved_by_id TEXT REFERENCES users(id),
  resolved_by_name TEXT,
  cancelled_by_id TEXT REFERENCES users(id),
  cancelled_by_name TEXT,
  cancel_reason TEXT NOT NULL DEFAULT '',
  cancelled_at INTEGER,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  received_at INTEGER,
  resolved_at INTEGER,
  pick_idempotency_key TEXT UNIQUE,
  deliver_idempotency_key TEXT UNIQUE,
  receive_idempotency_key TEXT UNIQUE,
  cancel_idempotency_key TEXT UNIQUE
);

INSERT INTO transfers_new (
  id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name,
  bucket, status, pick_qty, deliv_qty, recv_qty, recv_by_id, recv_by_name, recv_note,
  notify_driver, driver_ack, driver_ack_at, resolution, resolution_note,
  resolved_by_id, resolved_by_name, created_at, delivered_at, received_at, resolved_at,
  pick_idempotency_key, deliver_idempotency_key, receive_idempotency_key
)
SELECT
  id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name,
  bucket, status, pick_qty, deliv_qty, recv_qty, recv_by_id, recv_by_name, recv_note,
  notify_driver, driver_ack, driver_ack_at, resolution, resolution_note,
  resolved_by_id, resolved_by_name, created_at, delivered_at, received_at, resolved_at,
  pick_idempotency_key, deliver_idempotency_key, receive_idempotency_key
FROM transfers;

DROP TABLE transfers;
ALTER TABLE transfers_new RENAME TO transfers;

CREATE INDEX IF NOT EXISTS idx_transfers_status_to ON transfers(status, to_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_transfers_driver ON transfers(driver_id, status);
CREATE INDEX IF NOT EXISTS idx_transfers_created ON transfers(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_from_created ON transfers(from_warehouse_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_to_created ON transfers(to_warehouse_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_driver_created ON transfers(driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_status_created ON transfers(status, created_at DESC);

INSERT OR IGNORE INTO photos SELECT * FROM _bak_photos;
UPDATE movements
SET transfer_id = (SELECT b.transfer_id FROM _bak_movements b WHERE b.id = movements.id)
WHERE EXISTS (SELECT 1 FROM _bak_movements b WHERE b.id = movements.id);

DROP TABLE _bak_photos;
DROP TABLE _bak_movements;
