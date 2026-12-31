-- v40.33.0: customer invoice lines for tracked parts move stock. Additive only.
-- Link ledger rows written by invoice reconciliation back to the invoice, and record shortfalls.
ALTER TABLE inventory_movements ADD COLUMN document_id INTEGER REFERENCES documents(id);
CREATE TABLE IF NOT EXISTS inventory_shortages (
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  price_book_id INTEGER NOT NULL REFERENCES price_book(id),
  target_milli INTEGER NOT NULL DEFAULT 0,
  deducted_milli INTEGER NOT NULL DEFAULT 0,
  short_milli INTEGER NOT NULL DEFAULT 0,
  site_id INTEGER REFERENCES inventory_sites(id),
  document_id INTEGER REFERENCES documents(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY(job_id,price_book_id)
);
CREATE TABLE IF NOT EXISTS inventory_reconcile_errors (
  id INTEGER PRIMARY KEY,
  job_id INTEGER,
  document_id INTEGER,
  price_book_id INTEGER,
  message TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE IF NOT EXISTS inventory_invoice_links (
  job_id INTEGER NOT NULL,
  price_book_id INTEGER NOT NULL,
  PRIMARY KEY(job_id,price_book_id)
);
