-- A&C Basket Management Production Schema (Cloudflare D1 / SQLite)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS warehouses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#1d4ed8',
  in_use INTEGER NOT NULL DEFAULT 0 CHECK (in_use >= 0),
  empty INTEGER NOT NULL DEFAULT 0 CHECK (empty >= 0),
  damaged INTEGER NOT NULL DEFAULT 0 CHECK (damaged >= 0),
  destroy INTEGER NOT NULL DEFAULT 0 CHECK (destroy >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('staff', 'driver', 'manager', 'admin')),
  warehouse_id TEXT REFERENCES warehouses(id),
  last_warehouse_id TEXT REFERENCES warehouses(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  user_agent TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  plate_no TEXT NOT NULL,
  default_driver_id TEXT REFERENCES users(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY,
  from_warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  to_warehouse_id TEXT REFERENCES warehouses(id),
  vehicle_id TEXT REFERENCES vehicles(id),
  vehicle_label TEXT NOT NULL,
  driver_id TEXT NOT NULL REFERENCES users(id),
  driver_name TEXT NOT NULL,
  bucket TEXT NOT NULL DEFAULT 'inUse' CHECK (bucket IN ('inUse', 'empty')),
  status TEXT NOT NULL CHECK (status IN ('transit', 'mgr', 'received', 'diff', 'resolved')),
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
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  received_at INTEGER,
  resolved_at INTEGER,
  pick_idempotency_key TEXT UNIQUE,
  deliver_idempotency_key TEXT UNIQUE,
  receive_idempotency_key TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_transfers_status_to ON transfers(status, to_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_transfers_driver ON transfers(driver_id, status);
CREATE INDEX IF NOT EXISTS idx_transfers_created ON transfers(created_at DESC);

CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  transfer_id TEXT REFERENCES transfers(id) ON DELETE CASCADE,
  movement_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('pick', 'deliver', 'receive', 'damage')),
  storage_provider TEXT NOT NULL CHECK (storage_provider IN ('gdrive', 'd1_pending')),
  file_key TEXT NOT NULL,
  gdrive_file_id TEXT,
  gdrive_web_link TEXT,
  mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  data_base64 TEXT,
  taken_by_id TEXT NOT NULL REFERENCES users(id),
  taken_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_photos_transfer ON photos(transfer_id, kind);
CREATE INDEX IF NOT EXISTS idx_photos_movement ON photos(movement_id);
CREATE INDEX IF NOT EXISTS idx_photos_pending ON photos(storage_provider) WHERE storage_provider = 'd1_pending';

CREATE TABLE IF NOT EXISTS adjustment_reports (
  id TEXT PRIMARY KEY,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  actor_name TEXT NOT NULL,
  total_before INTEGER NOT NULL,
  total_after INTEGER NOT NULL,
  total_lost INTEGER NOT NULL DEFAULT 0,
  total_added INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_adj_reports_wh ON adjustment_reports(warehouse_id, created_at DESC);

CREATE TABLE IF NOT EXISTS adjustment_report_rows (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES adjustment_reports(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL CHECK (bucket IN ('inUse', 'empty', 'damaged', 'destroy')),
  qty_before INTEGER NOT NULL,
  qty_after INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_adj_rows_report ON adjustment_report_rows(report_id);

CREATE TABLE IF NOT EXISTS movements (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  from_warehouse_id TEXT REFERENCES warehouses(id),
  to_warehouse_id TEXT REFERENCES warehouses(id),
  qty INTEGER NOT NULL,
  transfer_id TEXT REFERENCES transfers(id),
  report_id TEXT REFERENCES adjustment_reports(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  actor_name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_movements_at ON movements(at DESC);
CREATE INDEX IF NOT EXISTS idx_movements_wh ON movements(from_warehouse_id, to_warehouse_id, at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(at DESC);

CREATE TABLE IF NOT EXISTS daily_stock_snapshots (
  snapshot_date TEXT NOT NULL,
  warehouse_id TEXT NOT NULL,
  warehouse_name TEXT NOT NULL,
  in_use INTEGER NOT NULL,
  empty INTEGER NOT NULL,
  damaged INTEGER NOT NULL,
  destroy INTEGER NOT NULL,
  in_transit INTEGER NOT NULL DEFAULT 0,
  in_review INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (snapshot_date, warehouse_id)
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system'
);

CREATE TABLE IF NOT EXISTS backup_runs (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('cron', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  gdrive_folder_id TEXT NOT NULL,
  files_json TEXT,
  photos_synced INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS sequences (
  name TEXT PRIMARY KEY,
  val INTEGER NOT NULL
);
INSERT OR IGNORE INTO sequences (name, val) VALUES ('transfer', 1);
INSERT OR IGNORE INTO system_settings (key, value, updated_at, updated_by) VALUES
  ('staff_can_switch_warehouse', 'true', 1732250000000, 'system'),
  ('require_photo_on_short_receive', 'false', 1732250000000, 'system'),
  ('gdrive_folder_id', '1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq', 1732250000000, 'system');
