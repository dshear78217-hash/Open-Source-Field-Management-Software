-- Automatic status changes from Verizon Connect Reveal GPS.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings (key,value) VALUES ('automation', '{"enabled":true,"default_radius_m":150,
 "shop":{"label":"Shop (set real address)","lat":32.2540,"lng":-110.9440,"radius_m":200},
 "rules":{"en_route":{"on":true,"dwell_s":60,"min_speed_mph":5},
          "on_site":{"on":true,"dwell_s":120,"max_speed_mph":3},
          "exit_done":{"on":true,"dwell_s":180,"auto_complete":false}}}');
-- Per-truck geofence state so dwell times survive between webhook/poll calls.
CREATE TABLE truck_geo_state (
  truck_id INTEGER PRIMARY KEY REFERENCES trucks(id),
  zone TEXT,                 -- 'shop' | 'job:<id>' | NULL (on the road)
  zone_since TEXT,
  moving_since TEXT,         -- moving outside every zone since
  exit_job_id INTEGER,       -- on-site job the truck has left
  exit_since TEXT,
  last_at TEXT
);
-- "Looks done" suggestions waiting for the office or tech to confirm.
CREATE TABLE job_suggestions (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL DEFAULT 'done',
  lat REAL, lng REAL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  resolved TEXT              -- NULL | 'accepted' | 'dismissed'
);
-- Raw feed log (last few hundred kept) for troubleshooting.
CREATE TABLE gps_log (
  id INTEGER PRIMARY KEY,
  truck_id INTEGER, source TEXT, kind TEXT, lat REAL, lng REAL, speed_mph REAL, at TEXT, raw TEXT
);
CREATE TABLE integration_status (key TEXT PRIMARY KEY, value TEXT, at TEXT);
