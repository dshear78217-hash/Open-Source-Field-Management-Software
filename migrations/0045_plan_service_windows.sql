-- v40.26.0: flexible service windows and contract details for maintenance plans. Add-only.
-- windows: JSON array of 1-4 {start_month, end_month, job_name?} objects.
ALTER TABLE agreements ADD COLUMN windows TEXT DEFAULT NULL;
ALTER TABLE agreements ADD COLUMN annual_price REAL DEFAULT NULL;
ALTER TABLE agreements ADD COLUMN contract_total REAL DEFAULT NULL;
ALTER TABLE agreements ADD COLUMN billing_terms TEXT DEFAULT NULL;
ALTER TABLE agreements ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agreements ADD COLUMN cancelled_at TEXT DEFAULT NULL;
