-- v40.33.0: receipts teach the price book. Additive only: two new tables, no existing table is changed.
CREATE TABLE IF NOT EXISTS receipt_scans (
  id INTEGER PRIMARY KEY,
  photo_hash TEXT NOT NULL UNIQUE,          -- SHA-256 of the image (same key the Inventory scan uses), shared by job uploads and Inventory scans
  source TEXT NOT NULL,                     -- 'inventory' | 'job'
  job_id INTEGER REFERENCES jobs(id),
  actor_id INTEGER,
  actor_name TEXT,
  supplier TEXT,
  reference TEXT,
  stock_applied INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS receipt_price_updates (
  id INTEGER PRIMARY KEY,
  scan_id INTEGER REFERENCES receipt_scans(id),
  price_book_id INTEGER REFERENCES price_book(id),
  action TEXT NOT NULL CHECK(action IN ('update','create')),
  part_name TEXT,
  before_json TEXT,
  after_json TEXT,
  source TEXT,
  job_id INTEGER,
  actor_name TEXT,
  reference TEXT,
  undone_at TEXT,
  undone_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS receipt_price_updates_created ON receipt_price_updates(created_at);
