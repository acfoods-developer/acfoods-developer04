-- 0010_consumable_pieces_unit.sql
-- Adds piece-level conversion metadata for consumables and requisition items.

ALTER TABLE consumables ADD COLUMN pieces_per_unit INTEGER NOT NULL DEFAULT 1;
ALTER TABLE consumables ADD COLUMN piece_unit TEXT NOT NULL DEFAULT 'ชิ้น';
ALTER TABLE consumable_requisition_items ADD COLUMN base_qty REAL NOT NULL DEFAULT 0;
