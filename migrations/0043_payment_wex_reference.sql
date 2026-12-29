-- v40.24.1: WEX payment identifiers and payment network. Add-only.
ALTER TABLE payments ADD COLUMN wex_id TEXT DEFAULT NULL;
ALTER TABLE payments ADD COLUMN network TEXT DEFAULT NULL;
ALTER TABLE payments ADD COLUMN wex_previous_references TEXT DEFAULT NULL;
CREATE INDEX IF NOT EXISTS payments_wex_id ON payments(wex_id);
