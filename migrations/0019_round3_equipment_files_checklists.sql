-- 0019 (round 3): equipment per customer/location, real file storage, flags/checklists from WEX, document dates, per-tech times.
-- ADDITIVE ONLY: no drops, no deletes, no data rewrites.

-- Equipment: the table already exists (location_id, unit_type, brand, model, serial, install_date, notes, warranty_end, filter_size, refrigerant, tonnage)
ALTER TABLE equipment ADD COLUMN wex_id TEXT;
ALTER TABLE equipment ADD COLUMN customer_id INTEGER REFERENCES customers(id);
ALTER TABLE equipment ADD COLUMN equip_type TEXT;            -- ac | furnace | heat_pump | mini_split | package | other
ALTER TABLE equipment ADD COLUMN label TEXT;                 -- "Upstairs unit", "Building A RTU-2"
ALTER TABLE equipment ADD COLUMN data_tag_notes TEXT;        -- what the data plate says (voltage, MCA, MOCP, refrigerant charge ...)
ALTER TABLE equipment ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE equipment ADD COLUMN source TEXT;
ALTER TABLE equipment ADD COLUMN created_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS equipment_wex_id ON equipment(wex_id) WHERE wex_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS equipment_customer ON equipment(customer_id);
ALTER TABLE job_equipment ADD COLUMN source TEXT;

-- Files linked to a customer, location, job, equipment unit and/or document. Bytes live in R2 when PHOTOS is bound, otherwise in file_chunks (D1 rows are limited to 2 MB, so files are cut into pieces).
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  wex_id TEXT,
  customer_id INTEGER REFERENCES customers(id),
  location_id INTEGER REFERENCES locations(id),
  job_id INTEGER REFERENCES jobs(id),
  equipment_id INTEGER REFERENCES equipment(id),
  document_id INTEGER REFERENCES documents(id),
  filename TEXT NOT NULL,
  content_type TEXT,
  size INTEGER,
  kind TEXT NOT NULL DEFAULT 'photo',      -- photo | nameplate | part | attachment | pdf
  note TEXT,
  r2_key TEXT,
  chunks INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  job_number TEXT,                         -- stamped at upload time so the file keeps its J-number
  uploaded_by TEXT,
  user_id INTEGER REFERENCES users(id),
  source TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS files_wex_id ON files(wex_id) WHERE wex_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS files_customer ON files(customer_id);
CREATE INDEX IF NOT EXISTS files_location ON files(location_id);
CREATE INDEX IF NOT EXISTS files_job ON files(job_id);
CREATE INDEX IF NOT EXISTS files_equipment ON files(equipment_id);
CREATE TABLE IF NOT EXISTS file_chunks (
  file_id INTEGER NOT NULL REFERENCES files(id),
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (file_id, seq)
);

-- Documents: WEX issue date, payment terms, due date
ALTER TABLE documents ADD COLUMN issue_date TEXT;          -- YYYY-MM-DD
ALTER TABLE documents ADD COLUMN payment_terms TEXT;       -- "Due on receipt", "Net 30" ...
ALTER TABLE documents ADD COLUMN due_date TEXT;            -- YYYY-MM-DD

-- Actual start/end per tech assignment. jobs.actual_start / actual_end stay as the job-level (legacy/derived) values.
ALTER TABLE job_techs ADD COLUMN actual_start TEXT;
ALTER TABLE job_techs ADD COLUMN actual_end TEXT;

-- Follow-up flags: WEX id, status, the WEX type text when it is not one of ours, assignee name as WEX had it, completion info
ALTER TABLE flags ADD COLUMN wex_id TEXT;
ALTER TABLE flags ADD COLUMN status TEXT;                  -- open | done | canceled (complete stays in step)
ALTER TABLE flags ADD COLUMN type_label TEXT;
ALTER TABLE flags ADD COLUMN assignee_label TEXT;
ALTER TABLE flags ADD COLUMN completed_at TEXT;
ALTER TABLE flags ADD COLUMN completed_by TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS flags_wex_id ON flags(wex_id) WHERE wex_id IS NOT NULL;

-- Checklists: named templates with typed items, attached to jobs (and optionally an invoice), with who/when per item.
ALTER TABLE checklists ADD COLUMN wex_id TEXT;
ALTER TABLE checklists ADD COLUMN description TEXT;
ALTER TABLE checklists ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE checklists ADD COLUMN attach_to TEXT NOT NULL DEFAULT 'job';   -- job | invoice | both (what auto-attach applies to)
ALTER TABLE checklists ADD COLUMN auto_add INTEGER NOT NULL DEFAULT 1;      -- 1 = attach automatically to the job types in applies_to_types
CREATE UNIQUE INDEX IF NOT EXISTS checklists_wex_id ON checklists(wex_id) WHERE wex_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS checklist_items (
  id INTEGER PRIMARY KEY,
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  position INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'checkbox' CHECK (item_type IN ('checkbox','pass_fail','text','number','dropdown')),
  unit TEXT,                                -- for number items: psi, F, V, A, in. w.c. ...
  required INTEGER NOT NULL DEFAULT 0,
  help TEXT,
  wex_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (checklist_id, label)
);
CREATE INDEX IF NOT EXISTS checklist_items_list ON checklist_items(checklist_id, position);
ALTER TABLE job_checklists ADD COLUMN wex_id TEXT;
ALTER TABLE job_checklists ADD COLUMN document_id INTEGER REFERENCES documents(id);   -- set when the list is also attached to an invoice
ALTER TABLE job_checklists ADD COLUMN status TEXT NOT NULL DEFAULT 'open';             -- open | complete
ALTER TABLE job_checklists ADD COLUMN completed_by TEXT;
ALTER TABLE job_checklists ADD COLUMN completed_at TEXT;
ALTER TABLE job_checklists ADD COLUMN created_at TEXT;
ALTER TABLE job_checklists ADD COLUMN created_by TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS job_checklists_wex_id ON job_checklists(wex_id) WHERE wex_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS checklist_results (
  id INTEGER PRIMARY KEY,
  job_checklist_id INTEGER NOT NULL REFERENCES job_checklists(id),
  item_id INTEGER NOT NULL REFERENCES checklist_items(id),
  checked INTEGER NOT NULL DEFAULT 0,      -- checkbox ticked, or pass_fail answered
  result TEXT,                             -- pass | fail | na  (pass_fail)
  value_text TEXT,
  value_number REAL,
  note TEXT,
  completed_by TEXT,
  completed_by_user_id INTEGER REFERENCES users(id),
  completed_at TEXT,
  UNIQUE (job_checklist_id, item_id)
);
