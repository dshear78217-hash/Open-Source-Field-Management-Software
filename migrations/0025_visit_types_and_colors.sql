-- Visit types + office-customizable colors for job types and visit types.
-- Additive only: one new column, one new table, a backfill. No drops or rewrites.
--
-- A visit type is the job's type (Service call, Install, Emergency call, Overtime call, …)
-- or a visit-only type (Return with part). The first visit inherits the job's type;
-- later existing visits default to Follow-up / recheck (we never guess Callback).
-- Shared types share one color (Service call default is bright green).

ALTER TABLE job_visits ADD COLUMN visit_type TEXT NOT NULL DEFAULT 'service'
  CHECK (visit_type IN (
    'service','emergency','overtime','checkup','switchover','install','maintenance',
    'proposal','warranty','followup','callback','swamp','water','oncall','return_with_part'
  ));

-- Visit #1 inherits the job's type from jobs.label / jobs.type.
UPDATE job_visits
SET visit_type = coalesce((
  SELECT CASE
    WHEN instr(' ' || upper(coalesce(j.label,'')) || ' ', ' ON CALL ') > 0 THEN 'oncall'
    WHEN instr(upper(coalesce(j.label,'') || ' ' || coalesce(j.type,'')), 'OVERTIME') > 0 THEN 'overtime'
    WHEN instr(upper(coalesce(j.label,'') || ' ' || coalesce(j.type,'')), 'EMERGENCY') > 0 OR j.type = 'emergency' OR j.priority = 'emergency' THEN 'emergency'
    WHEN instr(upper(coalesce(j.label,'')), 'FOLLOW') > 0 THEN 'followup'
    WHEN instr(upper(coalesce(j.label,'')), 'WARRANTY') > 0 THEN 'warranty'
    WHEN instr(upper(coalesce(j.label,'')), 'PROPOSAL') > 0 OR instr(upper(coalesce(j.label,'')), 'ESTIMATE') > 0 THEN 'proposal'
    WHEN instr(upper(coalesce(j.label,'') || ' ' || coalesce(j.type,'')), 'INSTALL') > 0 OR j.type = 'install' THEN 'install'
    WHEN instr(upper(coalesce(j.label,'')), 'CHECKUP') > 0 THEN 'checkup'
    WHEN instr(upper(coalesce(j.label,'')), 'SWITCHOVER') > 0 THEN 'switchover'
    WHEN instr(upper(coalesce(j.label,'')), 'CALLBACK') > 0 THEN 'callback'
    WHEN instr(upper(coalesce(j.label,'') || ' ' || coalesce(j.type,'')), 'SWAMP') > 0 OR j.type = 'swamp_cooler' THEN 'swamp'
    WHEN instr(upper(coalesce(j.label,'')), 'WATER HEATER') > 0 OR j.type = 'water_heater' THEN 'water'
    WHEN instr(upper(coalesce(j.label,'') || ' ' || coalesce(j.type,'')), 'MAINTENANCE') > 0 OR j.type = 'maintenance' THEN 'maintenance'
    ELSE 'service'
  END
  FROM jobs j WHERE j.id = job_visits.job_id
), 'service')
WHERE seq = 1;

UPDATE job_visits SET visit_type = 'followup' WHERE seq > 1;

-- Empty table = every type uses its built-in default. Reset = delete the row(s).
-- Shared job/visit types (service, install, …) use one color; customize once, it applies to both.
CREATE TABLE IF NOT EXISTS type_colors (
  kind TEXT NOT NULL CHECK (kind IN ('job','visit')),
  key  TEXT NOT NULL,
  color TEXT NOT NULL,
  fg    TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (kind, key)
);
