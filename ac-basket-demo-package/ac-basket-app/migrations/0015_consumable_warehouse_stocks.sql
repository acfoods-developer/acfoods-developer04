-- 0015_consumable_warehouse_stocks.sql
-- Adds per-warehouse consumable stock balances and warehouse tracking on stock logs.

CREATE TABLE IF NOT EXISTS consumable_warehouse_stocks (
  consumable_id TEXT NOT NULL REFERENCES consumables(id) ON DELETE CASCADE,
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  qty REAL NOT NULL DEFAULT 0 CHECK (qty >= 0),
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (consumable_id, warehouse_id)
);

ALTER TABLE consumable_stock_logs ADD COLUMN warehouse_id TEXT REFERENCES warehouses(id);
ALTER TABLE consumable_stock_logs ADD COLUMN warehouse_action TEXT;

CREATE INDEX IF NOT EXISTS idx_consumable_stock_logs_warehouse ON consumable_stock_logs(warehouse_id, created_at DESC);
