-- 0011_audit_indexes_and_backfill.sql
-- Enforces case-insensitive uniqueness on basket_types & consumables and backfills base_qty.

CREATE UNIQUE INDEX IF NOT EXISTS idx_basket_types_code_nocase ON basket_types(LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_basket_types_name_nocase ON basket_types(LOWER(name));
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumables_code_nocase ON consumables(LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumables_name_nocase ON consumables(LOWER(name));

UPDATE consumable_requisition_items SET base_qty = qty WHERE base_qty <= 0;
