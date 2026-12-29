-- v40.22: add the "Measure duct" job/visit type.
-- job_visits.visit_type has a CHECK list, so the table is rebuilt with 'measure_duct' added.
-- Rows and ids are preserved. D1 does not persist PRAGMA foreign_keys=OFF, so rows that point at visits
-- (job_visit_techs, documents.visit_id, line_items.visit_id) are moved aside and put back after the swap.

CREATE TABLE job_visits_new (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  visit_key TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 1,
  sched_date TEXT,
  start_time TEXT,
  end_time TEXT,
  duration_min INTEGER,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','en_route','at_job','complete')),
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
    ))
);

INSERT INTO job_visits_new (id, job_id, visit_key, seq, sched_date, start_time, end_time, duration_min, status, status_at, en_route_at, actual_start, actual_end, notes, deleted_at, created_at, updated_at, visit_type)
SELECT id, job_id, visit_key, seq, sched_date, start_time, end_time, duration_min, status, status_at, en_route_at, actual_start, actual_end, notes, deleted_at, created_at, updated_at, visit_type FROM job_visits;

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

INSERT INTO job_visit_techs (visit_id, user_id) SELECT visit_id, user_id FROM job_visit_techs_hold;
UPDATE documents SET visit_id = (SELECT h.visit_id FROM documents_visit_hold h WHERE h.id = documents.id) WHERE id IN (SELECT id FROM documents_visit_hold);
UPDATE line_items SET visit_id = (SELECT h.visit_id FROM line_items_visit_hold h WHERE h.id = line_items.id) WHERE id IN (SELECT id FROM line_items_visit_hold);

DROP TABLE job_visit_techs_hold;
DROP TABLE documents_visit_hold;
DROP TABLE line_items_visit_hold;
