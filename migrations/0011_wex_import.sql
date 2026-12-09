-- External WEX/Payzerware ids for idempotent import. Does not alter existing WEX alignment columns.
ALTER TABLE customers ADD COLUMN wex_id TEXT;
ALTER TABLE locations ADD COLUMN wex_id TEXT;
ALTER TABLE users ADD COLUMN wex_id TEXT;
ALTER TABLE jobs ADD COLUMN wex_id TEXT;
ALTER TABLE documents ADD COLUMN wex_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS customers_wex_id ON customers(wex_id) WHERE wex_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS locations_wex_id ON locations(wex_id) WHERE wex_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_wex_id ON users(wex_id) WHERE wex_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS jobs_wex_id ON jobs(wex_id) WHERE wex_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS documents_wex_id ON documents(wex_id) WHERE wex_id IS NOT NULL;
