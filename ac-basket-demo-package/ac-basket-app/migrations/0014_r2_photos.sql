-- 0014_r2_photos.sql
-- Rebuilds photos table to allow R2 storage_provider and consumable_req_id references.

CREATE TABLE photos_new (
  id TEXT PRIMARY KEY,
  transfer_id TEXT REFERENCES transfers(id) ON DELETE CASCADE,
  movement_id TEXT,
  consumable_req_id TEXT REFERENCES consumable_requisitions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('pick', 'deliver', 'receive', 'damage')),
  storage_provider TEXT NOT NULL,
  file_key TEXT NOT NULL,
  gdrive_file_id TEXT,
  gdrive_web_link TEXT,
  mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  data_base64 TEXT,
  taken_by_id TEXT NOT NULL REFERENCES users(id),
  taken_at INTEGER NOT NULL
);

INSERT INTO photos_new (
  id, transfer_id, movement_id, consumable_req_id, kind, storage_provider,
  file_key, gdrive_file_id, gdrive_web_link, mime_type, size_bytes, data_base64, taken_by_id, taken_at
)
SELECT
  id, transfer_id, movement_id, NULL, kind, storage_provider,
  file_key, gdrive_file_id, gdrive_web_link, mime_type, size_bytes, data_base64, taken_by_id, taken_at
FROM photos;

DROP TABLE photos;
ALTER TABLE photos_new RENAME TO photos;

CREATE INDEX IF NOT EXISTS idx_photos_transfer ON photos(transfer_id, kind);
CREATE INDEX IF NOT EXISTS idx_photos_movement ON photos(movement_id);
CREATE INDEX IF NOT EXISTS idx_photos_cons_req ON photos(consumable_req_id);
CREATE INDEX IF NOT EXISTS idx_photos_pending ON photos(storage_provider) WHERE storage_provider = 'd1_pending';
