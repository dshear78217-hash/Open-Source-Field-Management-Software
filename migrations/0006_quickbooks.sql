-- QuickBooks: payments are real records now; every exportable thing carries an exported marker and QBO ids.
CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  amount REAL NOT NULL,
  method TEXT,                 -- check | cash | card | plan | other
  reference TEXT,              -- check number etc.
  paid_at TEXT NOT NULL,       -- Arizona date YYYY-MM-DD
  recorded_by TEXT,
  qb_exported_at TEXT, qb_export_batch TEXT, qb_id TEXT, qb_synced_at TEXT
);
ALTER TABLE documents ADD COLUMN qb_exported_at TEXT;
ALTER TABLE documents ADD COLUMN qb_export_batch TEXT;
ALTER TABLE documents ADD COLUMN qb_id TEXT;          -- QBO Invoice Id once pushed
ALTER TABLE documents ADD COLUMN qb_synced_at TEXT;
ALTER TABLE documents ADD COLUMN finalized_at TEXT;   -- when the office finalized it (export date range uses this)
ALTER TABLE customers ADD COLUMN qb_exported_at TEXT;
ALTER TABLE customers ADD COLUMN qb_export_batch TEXT;
ALTER TABLE customers ADD COLUMN qb_id TEXT;
ALTER TABLE price_book ADD COLUMN qb_id TEXT;
CREATE TABLE qb_sync_log (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,        -- customer | item | invoice | payment | connect
  entity_id INTEGER,
  action TEXT NOT NULL,        -- create | skip | find
  status TEXT NOT NULL,        -- ok | error | skipped
  qb_id TEXT, error TEXT, requested_by TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE qb_exports (id TEXT PRIMARY KEY, kind TEXT, format TEXT, date_from TEXT, date_to TEXT, rows INTEGER, by TEXT, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')));
INSERT INTO settings (key,value) VALUES ('qb','{"ar_account":"Accounts Receivable","income_account":"Service Income","parts_account":"Parts Income","tax_account":"Sales Tax Payable","deposit_account":"Undeposited Funds","terms":"Due on receipt","tax_code":"TAX","non_tax_code":"NON"}');
