-- Custom property and job access fields. No plaintext access values in audit event payloads.
CREATE TABLE access_values (
  id INTEGER PRIMARY KEY,
  field_key TEXT NOT NULL,
  job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  location_id INTEGER REFERENCES locations(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_by TEXT,
  CHECK ((job_id IS NOT NULL) != (location_id IS NOT NULL))
);
CREATE UNIQUE INDEX access_values_job ON access_values(job_id,field_key) WHERE job_id IS NOT NULL;
CREATE UNIQUE INDEX access_values_location ON access_values(location_id,field_key) WHERE location_id IS NOT NULL;
