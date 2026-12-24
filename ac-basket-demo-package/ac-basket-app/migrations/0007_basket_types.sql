-- 0007_basket_types.sql
-- Adds multi-basket-type support (basket_types + warehouse_basket_stocks + basket_type_id on transactions).
-- Preserves 100% of existing production stocks, transfers, movements, and adjustment reports under default type 'STD'.

CREATE TABLE IF NOT EXISTS basket_types (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#1d4ed8',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO basket_types (id, code, name, color_hex, sort_order, is_active, created_at, updated_at)
VALUES ('STD', 'STD', 'ตะกร้ามาตรฐาน', '#1d4ed8', 0, 1, 1732250000000, 1732250000000);

CREATE TABLE IF NOT EXISTS warehouse_basket_stocks (
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  basket_type_id TEXT NOT NULL REFERENCES basket_types(id),
  in_use INTEGER NOT NULL DEFAULT 0 CHECK (in_use >= 0),
  empty INTEGER NOT NULL DEFAULT 0 CHECK (empty >= 0),
  damaged INTEGER NOT NULL DEFAULT 0 CHECK (damaged >= 0),
  destroy INTEGER NOT NULL DEFAULT 0 CHECK (destroy >= 0),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (warehouse_id, basket_type_id)
);

CREATE INDEX IF NOT EXISTS idx_wh_btype_stock_type ON warehouse_basket_stocks(basket_type_id);

INSERT OR IGNORE INTO warehouse_basket_stocks
  (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
SELECT id, 'STD', in_use, empty, damaged, destroy, version, updated_at
FROM warehouses;

ALTER TABLE transfers ADD COLUMN basket_type_id TEXT NOT NULL DEFAULT 'STD';
ALTER TABLE movements ADD COLUMN basket_type_id TEXT NOT NULL DEFAULT 'STD';
ALTER TABLE adjustment_reports ADD COLUMN basket_type_id TEXT NOT NULL DEFAULT 'STD';

CREATE INDEX IF NOT EXISTS idx_transfers_btype ON transfers(basket_type_id, status);
CREATE INDEX IF NOT EXISTS idx_movements_btype ON movements(basket_type_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_adj_reports_wh_btype ON adjustment_reports(warehouse_id, basket_type_id, created_at DESC);
