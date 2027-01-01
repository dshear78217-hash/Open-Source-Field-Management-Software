-- v40.35.0: customer PO on jobs and invoices, plus installation permit tracking.
-- Add-only. Existing rows stay unchanged (new columns are NULL).
-- SQLite has no ADD COLUMN IF NOT EXISTS; wrangler records this file after a successful apply.
ALTER TABLE jobs ADD COLUMN customer_po TEXT;
ALTER TABLE jobs ADD COLUMN permit_number TEXT;
ALTER TABLE jobs ADD COLUMN permit_jurisdiction TEXT;
ALTER TABLE jobs ADD COLUMN permit_status TEXT;
ALTER TABLE jobs ADD COLUMN inspection_date TEXT;
ALTER TABLE documents ADD COLUMN customer_po TEXT;
CREATE INDEX IF NOT EXISTS jobs_customer_po ON jobs(customer_po);
CREATE INDEX IF NOT EXISTS documents_customer_po ON documents(customer_po);
