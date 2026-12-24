-- 0008_basket_type_bucket_labels.sql
-- Adds per-basket-type custom bucket status labels.

ALTER TABLE basket_types ADD COLUMN label_in_use TEXT;
ALTER TABLE basket_types ADD COLUMN label_empty TEXT;
ALTER TABLE basket_types ADD COLUMN label_damaged TEXT;
ALTER TABLE basket_types ADD COLUMN label_destroy TEXT;
