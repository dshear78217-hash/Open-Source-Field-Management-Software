-- Admin pages. users.color is unused (schedule colors are job-type colors only).
-- Profile photos: R2 key when PHOTOS is bound, otherwise photo_data (same fallback idea as job files).
ALTER TABLE users ADD COLUMN color TEXT;
ALTER TABLE users ADD COLUMN photo_r2_key TEXT;
ALTER TABLE users ADD COLUMN photo_type TEXT;
ALTER TABLE users ADD COLUMN photo_data BLOB;
ALTER TABLE users ADD COLUMN photo_at TEXT;
