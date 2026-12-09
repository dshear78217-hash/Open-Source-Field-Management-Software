-- 0021: fit the real WEX checklist / equipment data. Additive only.
-- Checklists: templates may be name-only (items filled in later); dropdown items; per-item "Skip"; checklist comment; several invoices per checklist; suggestions are dismissable.
ALTER TABLE checklists ADD COLUMN expected_item_count INTEGER;          -- WEX "# of items" for templates whose items are not known yet
ALTER TABLE checklist_items ADD COLUMN options TEXT;                    -- JSON list for dropdown items
ALTER TABLE checklist_results ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE job_checklists ADD COLUMN comment TEXT;
CREATE TABLE IF NOT EXISTS job_checklist_docs (
  job_checklist_id INTEGER NOT NULL REFERENCES job_checklists(id),
  document_id INTEGER NOT NULL REFERENCES documents(id),
  PRIMARY KEY (job_checklist_id, document_id)
);
CREATE TABLE IF NOT EXISTS checklist_dismissals (
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (job_id, checklist_id)
);
-- (jobs.label already keeps the WEX job type text, e.g. SYSTEM CHECKUP; checklist rules match on it)
-- Equipment extras seen in WEX
ALTER TABLE equipment ADD COLUMN location_in_building TEXT;
ALTER TABLE equipment ADD COLUMN warranty_text TEXT;
ALTER TABLE equipment ADD COLUMN confined_space INTEGER;
ALTER TABLE equipment ADD COLUMN status_label TEXT;
