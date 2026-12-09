-- Multi-visit jobs. A job (one request, one job number) can have several visits; each visit has its own
-- date/window, techs, planned duration, tech status and actual times. Add-only: job-level schedule fields stay
-- readable for back-compat and mirror visit #1 / the earliest active visit.
CREATE TABLE IF NOT EXISTS job_visits (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  visit_key TEXT NOT NULL,                 -- caller's key (WEX), else 'YYYY-MM-DDTHH:MM'; unique per job
  seq INTEGER NOT NULL DEFAULT 1,          -- 1, 2, 3 … in creation order
  sched_date TEXT,                         -- YYYY-MM-DD Arizona local
  start_time TEXT,                         -- HH:MM Arizona local
  end_time TEXT,                           -- HH:MM Arizona local
  duration_min INTEGER,                    -- planned length; window, then 90, when null
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','en_route','at_job','complete')),
  status_at TEXT,                          -- UTC ISO of the last status change
  en_route_at TEXT,                        -- UTC ISO
  actual_start TEXT,                       -- UTC ISO
  actual_end TEXT,                         -- UTC ISO
  notes TEXT,
  deleted_at TEXT,                         -- soft remove; never hard-deleted
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS job_visits_key ON job_visits(job_id, visit_key);
CREATE INDEX IF NOT EXISTS job_visits_day ON job_visits(sched_date, start_time);
CREATE INDEX IF NOT EXISTS job_visits_job ON job_visits(job_id, seq);

CREATE TABLE IF NOT EXISTS job_visit_techs (
  visit_id INTEGER NOT NULL REFERENCES job_visits(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (visit_id, user_id)
);

-- Per-visit charges: nullable; existing invoices/lines stay job-level (NULL).
ALTER TABLE documents ADD COLUMN visit_id INTEGER REFERENCES job_visits(id);
ALTER TABLE line_items ADD COLUMN visit_id INTEGER REFERENCES job_visits(id);

-- Every existing scheduled job becomes visit #1, carrying its window, duration, status and actuals.
INSERT INTO job_visits (job_id, visit_key, seq, sched_date, start_time, end_time, duration_min, status, status_at, en_route_at, actual_start, actual_end, created_at, updated_at)
SELECT j.id,
       substr(j.scheduled_start, 1, 16),
       1,
       substr(j.scheduled_start, 1, 10),
       substr(j.scheduled_start, 12, 5),
       CASE WHEN j.scheduled_end IS NOT NULL THEN substr(j.scheduled_end, 12, 5) END,
       j.duration_min,
       CASE WHEN j.status IN ('idle','en_route','at_job','complete') THEN j.status ELSE 'idle' END,
       coalesce(j.updated_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')),
       CASE WHEN j.status IN ('en_route','at_job','complete') THEN j.actual_start END,
       j.actual_start,
       j.actual_end,
       strftime('%Y-%m-%dT%H:%M:%SZ','now'),
       strftime('%Y-%m-%dT%H:%M:%SZ','now')
FROM jobs j
WHERE j.scheduled_start IS NOT NULL
  AND j.status != 'canceled'
  AND NOT EXISTS (SELECT 1 FROM job_visits v WHERE v.job_id = j.id);

-- Visit #1 techs: the primary tech plus everyone on job_techs.
INSERT OR IGNORE INTO job_visit_techs (visit_id, user_id)
SELECT v.id, j.tech_id FROM job_visits v JOIN jobs j ON j.id = v.job_id WHERE v.seq = 1 AND j.tech_id IS NOT NULL;
INSERT OR IGNORE INTO job_visit_techs (visit_id, user_id)
SELECT v.id, jt.user_id FROM job_visits v JOIN job_techs jt ON jt.job_id = v.job_id WHERE v.seq = 1;
