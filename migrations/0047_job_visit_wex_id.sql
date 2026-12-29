-- v40.28.0: optional WEX appointment id for each visit. Add-only.
-- Existing visits keep NULL until a WEX import adopts them.
ALTER TABLE job_visits ADD COLUMN wex_id TEXT DEFAULT NULL;
CREATE UNIQUE INDEX job_visits_wex_id ON job_visits(job_id, wex_id) WHERE wex_id IS NOT NULL;
