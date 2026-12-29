-- v40.29.0: office-only "WEX Notes" + cleanup of notes imported from WEX, and a "canceled" visit status.
-- 1) notes.office_only = 1 marks WEX-generated intake / job-type info. Only office users (users.role = 'admin')
--    ever receive these notes from the API. Techs and agent API keys never do.
-- 2) Moves the "Imported from WEX ..." job summary blocks (wex_id NOTE-<job>-IMPORT) into WEX Notes.
-- 3) Removes import-added bracket prefixes ("[proposal] ", "[appointment] ", "[WEX customer note] ") at the start of a body.
-- 4) Removes the import-added "Appt. M/D/YYYY h:mm am - h:mm pm MST:" header from initial call, call and appointment notes.
-- Rules 2-4 only touch notes with created_by = 'wex-import' that nobody has edited (edited_at IS NULL).
-- Every changed row is saved first in wex_notes_cleanup_backup so the cleanup can be undone.

ALTER TABLE notes ADD COLUMN office_only INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS notes_office_only ON notes(office_only) WHERE office_only = 1;

-- Allow notes.type to keep WEX proposal and appointment types instead of putting them in the note text.
-- No table references notes, and notes has no triggers or views.
CREATE TABLE notes_new (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  location_id INTEGER REFERENCES locations(id),
  job_id INTEGER REFERENCES jobs(id),
  type TEXT NOT NULL CHECK (type IN ('initial_call','call','job','customer','invoice','proposal','appointment')),
  body TEXT NOT NULL,
  flagged INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  wex_id TEXT,
  document_id INTEGER REFERENCES documents(id),
  deleted_at TEXT,
  edited_at TEXT,
  edited_by TEXT,
  office_only INTEGER NOT NULL DEFAULT 0
);
INSERT INTO notes_new (id,customer_id,location_id,job_id,type,body,flagged,created_by,created_at,wex_id,document_id,deleted_at,edited_at,edited_by,office_only)
  SELECT id,customer_id,location_id,job_id,type,body,flagged,created_by,created_at,wex_id,document_id,deleted_at,edited_at,edited_by,office_only FROM notes;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;
CREATE INDEX notes_job ON notes(job_id);
CREATE INDEX notes_loc ON notes(location_id);
CREATE UNIQUE INDEX notes_wex_id ON notes(wex_id) WHERE wex_id IS NOT NULL;
CREATE INDEX notes_doc ON notes(document_id);
CREATE INDEX notes_customer ON notes(customer_id);
CREATE INDEX notes_office_only ON notes(office_only) WHERE office_only = 1;

CREATE TABLE IF NOT EXISTS wex_notes_cleanup_backup (
  note_id INTEGER PRIMARY KEY,
  body TEXT NOT NULL,
  office_only INTEGER NOT NULL,
  type TEXT,
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Rule 2: WEX-generated import summary blocks -> office-only WEX Notes.
INSERT OR IGNORE INTO wex_notes_cleanup_backup (note_id, body, office_only, type)
  SELECT id, body, office_only, type FROM notes
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND deleted_at IS NULL
    AND wex_id LIKE 'NOTE-%-IMPORT' AND body LIKE 'Imported from WEX%' AND office_only = 0;
UPDATE notes SET office_only = 1
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND deleted_at IS NULL
    AND wex_id LIKE 'NOTE-%-IMPORT' AND body LIKE 'Imported from WEX%' AND office_only = 0;

-- Rule 3: leading bracket prefix.
INSERT OR IGNORE INTO wex_notes_cleanup_backup (note_id, body, office_only, type)
  SELECT id, body, office_only, type FROM notes
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND office_only = 0
    AND (lower(body) LIKE '[proposal]%' OR lower(body) LIKE '[appointment]%' OR body LIKE '[WEX customer note]%');
-- Preserve the type that the old server put into the text, for job notes.
UPDATE notes SET type = CASE WHEN lower(body) LIKE '[proposal]%' THEN 'proposal' ELSE 'appointment' END
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND office_only = 0
    AND type = 'job'
    AND (lower(body) LIKE '[proposal]%' OR lower(body) LIKE '[appointment]%')
    AND trim(substr(body, instr(body, ']') + 1)) <> '';
UPDATE notes SET body = ltrim(substr(body, instr(body, ']') + 1), ' ' || char(9) || char(10) || char(13))
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND office_only = 0
    AND (lower(body) LIKE '[proposal]%' OR lower(body) LIKE '[appointment]%' OR body LIKE '[WEX customer note]%')
    AND trim(substr(body, instr(body, ']') + 1)) <> '';

-- Rule 4: leading "Appt. M/D/YYYY h:mm am - h:mm pm MST:" header on initial_call / call / appointment notes.
INSERT OR IGNORE INTO wex_notes_cleanup_backup (note_id, body, office_only, type)
  SELECT id, body, office_only, type FROM notes
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND office_only = 0
    AND (type IN ('initial_call', 'call') OR upper(wex_id) LIKE '%-APPOINTMENT-%')
    AND body LIKE 'Appt. %/%/____ %:% _m - %:% _m MST:%'
    AND body GLOB 'Appt. [0-9]*'
    AND trim(substr(body, instr(body, ' MST:') + 5)) <> '';
UPDATE notes SET body = ltrim(substr(body, instr(body, ' MST:') + 5), ' ' || char(9) || char(10) || char(13))
  WHERE created_by = 'wex-import' AND edited_at IS NULL AND office_only = 0
    AND (type IN ('initial_call', 'call') OR upper(wex_id) LIKE '%-APPOINTMENT-%')
    AND body LIKE 'Appt. %/%/____ %:% _m - %:% _m MST:%'
    AND body GLOB 'Appt. [0-9]*'
    AND trim(substr(body, instr(body, ' MST:') + 5)) <> '';

-- 5) v40.29.0: visits can be "canceled" (WEX CANCELLED appointments). job_visits.status has a CHECK list,
-- so the table is rebuilt the same way as migration 0039. Rows, ids, techs and invoice links are preserved.

CREATE TABLE job_visits_new (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  visit_key TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 1,
  sched_date TEXT,
  start_time TEXT,
  end_time TEXT,
  duration_min INTEGER,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','en_route','at_job','complete','canceled')),
  status_at TEXT,
  en_route_at TEXT,
  actual_start TEXT,
  actual_end TEXT,
  notes TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  visit_type TEXT NOT NULL DEFAULT 'service'
    CHECK (visit_type IN (
      'service','emergency','overtime','checkup','switchover','install','maintenance',
      'proposal','warranty','followup','callback','swamp','water','oncall','return_with_part','measure_duct'
    )),
  wex_id TEXT DEFAULT NULL
);

INSERT INTO job_visits_new (id, job_id, visit_key, seq, sched_date, start_time, end_time, duration_min, status, status_at, en_route_at, actual_start, actual_end, notes, deleted_at, created_at, updated_at, visit_type, wex_id)
SELECT id, job_id, visit_key, seq, sched_date, start_time, end_time, duration_min, status, status_at, en_route_at, actual_start, actual_end, notes, deleted_at, created_at, updated_at, visit_type, wex_id FROM job_visits;

CREATE TABLE job_visit_techs_hold AS SELECT visit_id, user_id FROM job_visit_techs;
CREATE TABLE documents_visit_hold AS SELECT id, visit_id FROM documents WHERE visit_id IS NOT NULL;
CREATE TABLE line_items_visit_hold AS SELECT id, visit_id FROM line_items WHERE visit_id IS NOT NULL;

DELETE FROM job_visit_techs;
UPDATE documents SET visit_id = NULL WHERE visit_id IS NOT NULL;
UPDATE line_items SET visit_id = NULL WHERE visit_id IS NOT NULL;

DROP TABLE job_visits;
ALTER TABLE job_visits_new RENAME TO job_visits;

CREATE UNIQUE INDEX job_visits_key ON job_visits(job_id, visit_key);
CREATE INDEX job_visits_day ON job_visits(sched_date, start_time);
CREATE INDEX job_visits_job ON job_visits(job_id, seq);
CREATE UNIQUE INDEX job_visits_wex_id ON job_visits(job_id, wex_id) WHERE wex_id IS NOT NULL;

INSERT INTO job_visit_techs (visit_id, user_id) SELECT visit_id, user_id FROM job_visit_techs_hold;
UPDATE documents SET visit_id = (SELECT h.visit_id FROM documents_visit_hold h WHERE h.id = documents.id) WHERE id IN (SELECT id FROM documents_visit_hold);
UPDATE line_items SET visit_id = (SELECT h.visit_id FROM line_items_visit_hold h WHERE h.id = line_items.id) WHERE id IN (SELECT id FROM line_items_visit_hold);

DROP TABLE job_visit_techs_hold;
DROP TABLE documents_visit_hold;
DROP TABLE line_items_visit_hold;
