-- 0027 (v30): On-call schedule. On call is no longer a job or visit type; it is a schedule indicator
-- (a translucent band on the board). Additive only: one new table, no writes to existing tables.
-- kind: 'range'    = tech on call every day start_date..end_date (inclusive, America/Phoenix dates)
--       'rotation' = weekly rotation; rotation JSON {"roster":[tech ids], "anchor":"YYYY-MM-DD", "weeks_per_tech":1, "days":[0..6]}
--                    tech_id = first tech in the roster; end_date '9999-12-31' = open-ended
--       'swap'     = one-off replacement for a day or a short range; beats range and rotation
-- Precedence per date: swap > range > rotation. Overlapping writes of the SAME kind are rejected (409).
CREATE TABLE IF NOT EXISTS on_call_assignments (
  id INTEGER PRIMARY KEY,
  tech_id INTEGER NOT NULL REFERENCES users(id),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'range' CHECK (kind IN ('range','rotation','swap')),
  rotation TEXT,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS on_call_assignments_dates ON on_call_assignments (start_date, end_date);
