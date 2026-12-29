-- v40.24.0: optional expiration date for maintenance plans. Add-only.
ALTER TABLE agreements ADD COLUMN end_date TEXT DEFAULT NULL;
