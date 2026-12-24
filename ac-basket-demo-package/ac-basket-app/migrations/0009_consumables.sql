-- 0009_consumables.sql
-- Adds consumables catalog, requisitions, requisition items, and stock logs.

CREATE TABLE IF NOT EXISTS consumables (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'ชิ้น',
  unit_price REAL NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  stock_qty INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  min_stock INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  enforce_stock INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_consumables_active_sort ON consumables(is_active, sort_order, created_at);

CREATE TABLE IF NOT EXISTS consumable_requisitions (
  id TEXT PRIMARY KEY,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  vehicle_id TEXT REFERENCES vehicles(id),
  vehicle_label TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL REFERENCES users(id),
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  total_qty INTEGER NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  cancelled_by_name TEXT,
  cancelled_at INTEGER,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cons_req_created ON consumable_requisitions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cons_req_wh ON consumable_requisitions(warehouse_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cons_req_actor ON consumable_requisitions(actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cons_req_vehicle ON consumable_requisitions(vehicle_id);

CREATE TABLE IF NOT EXISTS consumable_requisition_items (
  id TEXT PRIMARY KEY,
  requisition_id TEXT NOT NULL REFERENCES consumable_requisitions(id) ON DELETE CASCADE,
  consumable_id TEXT NOT NULL REFERENCES consumables(id),
  consumable_code TEXT NOT NULL,
  consumable_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 1),
  unit_price REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_cons_req_items_req ON consumable_requisition_items(requisition_id);
CREATE INDEX IF NOT EXISTS idx_cons_req_items_con ON consumable_requisition_items(consumable_id);

CREATE TABLE IF NOT EXISTS consumable_stock_logs (
  id TEXT PRIMARY KEY,
  consumable_id TEXT NOT NULL REFERENCES consumables(id) ON DELETE CASCADE,
  consumable_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('in', 'adjust', 'requisition', 'cancel')),
  qty_before INTEGER NOT NULL,
  qty_delta INTEGER NOT NULL,
  qty_after INTEGER NOT NULL,
  unit_price REAL NOT NULL DEFAULT 0,
  ref_id TEXT,
  actor_id TEXT NOT NULL REFERENCES users(id),
  actor_name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cons_stock_logs_con ON consumable_stock_logs(consumable_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cons_stock_logs_at ON consumable_stock_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cons_stock_logs_ref ON consumable_stock_logs(ref_id, kind);
