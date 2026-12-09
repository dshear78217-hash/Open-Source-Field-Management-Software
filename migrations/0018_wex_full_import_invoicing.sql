-- 0018: fuller WEX import + working invoicing. ADDITIVE ONLY: no drops, no deletes, no data rewrites.

-- Customers
ALTER TABLE customers ADD COLUMN customer_type_source TEXT;      -- wex | inferred | NULL (staff/default). A WEX re-import with an explicit customer_type always corrects it.
ALTER TABLE customers ADD COLUMN billing_address TEXT;
ALTER TABLE customers ADD COLUMN billing_city TEXT;
ALTER TABLE customers ADD COLUMN billing_state TEXT;
ALTER TABLE customers ADD COLUMN billing_zip TEXT;
ALTER TABLE customers ADD COLUMN extra_phones TEXT;              -- JSON [{label, number}]

-- Contacts (customer contacts[] from WEX)
ALTER TABLE contacts ADD COLUMN wex_id TEXT;
ALTER TABLE contacts ADD COLUMN role_label TEXT;                 -- the WEX role text as sent ("Owner", "Office manager" ...)
ALTER TABLE contacts ADD COLUMN extra_phones TEXT;               -- JSON [{label, number}]
CREATE UNIQUE INDEX IF NOT EXISTS contacts_wex_id ON contacts(wex_id) WHERE wex_id IS NOT NULL;

-- Notes: WEX note id for de-duplication on re-run
ALTER TABLE notes ADD COLUMN wex_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS notes_wex_id ON notes(wex_id) WHERE wex_id IS NOT NULL;

-- Multiple techs per job. jobs.tech_id stays the primary tech.
CREATE TABLE IF NOT EXISTS job_techs (
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  is_primary INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (job_id, user_id)
);
CREATE INDEX IF NOT EXISTS job_techs_user ON job_techs(user_id);

-- Documents: WEX number (I-31364-1 / P-31364-1) next to our INV-/EST- label, WEX money fields, discount, conversion link
ALTER TABLE documents ADD COLUMN wex_number TEXT;
ALTER TABLE documents ADD COLUMN wex_subtotal REAL;
ALTER TABLE documents ADD COLUMN wex_tax REAL;
ALTER TABLE documents ADD COLUMN wex_total REAL;
ALTER TABLE documents ADD COLUMN wex_balance REAL;
ALTER TABLE documents ADD COLUMN discount_type TEXT;             -- NULL | percent | amount
ALTER TABLE documents ADD COLUMN discount_value REAL NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN source_document_id INTEGER REFERENCES documents(id);   -- estimate this invoice was converted from
CREATE INDEX IF NOT EXISTS documents_wex_number ON documents(wex_number);

-- Line items
ALTER TABLE line_items ADD COLUMN name TEXT;
ALTER TABLE line_items ADD COLUMN wex_line_id TEXT;
ALTER TABLE line_items ADD COLUMN wex_line_total REAL;

-- Price book: richer fields + wex_id so it can be imported idempotently
ALTER TABLE price_book ADD COLUMN description TEXT;
ALTER TABLE price_book ADD COLUMN category TEXT;
ALTER TABLE price_book ADD COLUMN cost REAL;
ALTER TABLE price_book ADD COLUMN taxable INTEGER NOT NULL DEFAULT 1;
ALTER TABLE price_book ADD COLUMN unit TEXT;
ALTER TABLE price_book ADD COLUMN wex_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS price_book_wex_id ON price_book(wex_id) WHERE wex_id IS NOT NULL;
