-- 0013_align_spec_and_cleanup.sql
-- Aligns bucket state labels and drops unused temporary photo indexes.

DROP INDEX IF EXISTS idx_photos_transfer_taken;
DROP INDEX IF EXISTS idx_photos_orphan_cleanup;
