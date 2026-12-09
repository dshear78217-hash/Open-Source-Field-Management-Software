-- Address lookup cache (Nominatim / Census). Hits avoid repeat calls; misses expire in application code.
CREATE TABLE IF NOT EXISTS geocode_cache (
  q TEXT PRIMARY KEY,
  lat REAL,
  lng REAL,
  display_name TEXT,
  source TEXT,
  found INTEGER NOT NULL DEFAULT 1,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Optional default geofence for a service address (jobs may still override).
ALTER TABLE locations ADD COLUMN geofence_radius_m REAL;
