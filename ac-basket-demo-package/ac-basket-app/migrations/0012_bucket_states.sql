-- 0012_bucket_states.sql
-- Adds configurable bucket_states table and custom stock table.

CREATE TABLE IF NOT EXISTS bucket_states (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  color TEXT DEFAULT '#64748b',
  icon TEXT DEFAULT '📦',
  sort_order INTEGER DEFAULT 0,
  is_system INTEGER DEFAULT 0,
  is_movable INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

INSERT OR IGNORE INTO bucket_states (key, label, color, icon, sort_order, is_system, is_movable, is_active) VALUES
  ('inUse', 'กำลังใช้งาน', '#1d4ed8', '✅', 0, 1, 1, 1),
  ('empty', 'ว่าง', '#60a5fa', '📭', 1, 1, 0, 1),
  ('damaged', 'ชำรุด', '#dc2626', '🔧', 2, 1, 0, 1),
  ('destroy', 'รอทำลาย', '#6b7280', '🗑️', 3, 1, 0, 1);

CREATE TABLE IF NOT EXISTS warehouse_basket_stock_custom (
  warehouse_id TEXT NOT NULL,
  basket_type_id TEXT NOT NULL,
  bucket_key TEXT NOT NULL,
  qty INTEGER DEFAULT 0,
  version INTEGER DEFAULT 0,
  PRIMARY KEY (warehouse_id, basket_type_id, bucket_key)
);
