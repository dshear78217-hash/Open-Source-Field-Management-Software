-- v40.23.1: stable WEX identifier for imported maintenance plans. Add-only.
ALTER TABLE agreements ADD COLUMN wex_id TEXT DEFAULT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agreements_wex_id ON agreements(wex_id) WHERE wex_id IS NOT NULL;
