-- FSM schema. Times: ISO-8601 UTC for events; scheduled_* are Arizona local (America/Phoenix, UTC-7, no DST) 'YYYY-MM-DDTHH:MM'.
CREATE TABLE trucks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  vehicle_no TEXT,               -- Verizon Connect Reveal vehicle number (fill in later)
  plate TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','tech')),
  phone TEXT,
  skills TEXT,                   -- comma list: repair,maintenance,install,swamp_cooler,water_heater,emergency,commercial
  truck_id INTEGER REFERENCES trucks(id),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT, email TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE locations (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  label TEXT, address TEXT NOT NULL, city TEXT, state TEXT DEFAULT 'AZ', zip TEXT,
  lat REAL, lng REAL, gate_code TEXT, notes TEXT
);
CREATE TABLE equipment (
  id INTEGER PRIMARY KEY,
  location_id INTEGER NOT NULL REFERENCES locations(id),
  unit_type TEXT NOT NULL,       -- e.g. Heat pump, Split A/C, Gas furnace, Swamp cooler, Water heater, Mini-split
  brand TEXT, model TEXT, serial TEXT, install_date TEXT, notes TEXT
);
CREATE TABLE agreements (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  location_id INTEGER REFERENCES locations(id),
  plan_name TEXT NOT NULL,
  visits_per_year INTEGER NOT NULL DEFAULT 2,
  price REAL,
  start_date TEXT,
  next_visit_due TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  location_id INTEGER REFERENCES locations(id),
  agreement_id INTEGER REFERENCES agreements(id),
  type TEXT NOT NULL CHECK (type IN ('repair','maintenance','install','swamp_cooler','water_heater','emergency')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','emergency')),
  -- WEX has THREE statuses. This column is the TECH status: idle | en_route | at_job | complete (+ canceled, office only).
  -- Appointment status (Scheduled / In Progress / Complete) is derived from it; Job status is job_status below.
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','en_route','at_job','complete','canceled')),
  job_status TEXT NOT NULL DEFAULT 'opened' CHECK (job_status IN ('opened','closed')),  -- office only; never automated
  confirmed INTEGER NOT NULL DEFAULT 0,   -- appointment Confirmed / Not Confirmed
  label TEXT,                              -- work-queue label: SERVICE CALL, INSTALL, PROPOSAL ...
  actual_start TEXT,                       -- set when tech goes En Route (UTC ISO)
  actual_end TEXT,                         -- set when tech goes Complete
  tenant_name TEXT, tenant_phone TEXT,     -- tenant/resident contact on property-managed jobs (customer = billing contact)
  invoice_prompt INTEGER NOT NULL DEFAULT 0, -- 1 = tech just finished, should dictate the invoice
  summary TEXT NOT NULL,
  notes TEXT,
  scheduled_start TEXT, scheduled_end TEXT,
  tech_id INTEGER REFERENCES users(id),
  truck_id INTEGER REFERENCES trucks(id),
  geofence_radius_m REAL,          -- NULL = use default from automation settings
  auto_status INTEGER NOT NULL DEFAULT 1, -- 0 = automation paused for this job (set by manual override)
  approval TEXT,                   -- NULL = normal, 'pending' = booked by an AI agent, waiting for the office
  created_by TEXT,                 -- 'user:<email>' or 'agent:<name>'
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX jobs_sched ON jobs(scheduled_start);
CREATE INDEX jobs_tech ON jobs(tech_id, scheduled_start);
CREATE TABLE job_events (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  status TEXT,                    -- new status, or NULL for a note-only event
  note TEXT,
  source TEXT NOT NULL DEFAULT 'office' CHECK (source IN ('office','tech','verizon','system')),
  user_id INTEGER REFERENCES users(id),
  lat REAL, lng REAL, accuracy_m REAL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX job_events_job ON job_events(job_id, at);
CREATE TABLE job_photos (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  r2_key TEXT, filename TEXT, content_type TEXT, size INTEGER,
  user_id INTEGER REFERENCES users(id),
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('estimate','invoice')),
  number TEXT NOT NULL,
  job_id INTEGER REFERENCES jobs(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'draft',  -- draft (shown as 'Open-Draft Unpaid' for invoices) -> pending_approval (agent) -> final -> sent -> paid | void ; proposals: ... sent -> accepted/declined
  created_by TEXT,
  tax_rate REAL NOT NULL DEFAULT 0,      -- percent; set per Tucson/AZ TPT rules by the office
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE line_items (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL DEFAULT 0,
  taxable INTEGER NOT NULL DEFAULT 1
);
-- Last known truck positions, written by the Reveal webhook (if used) or a poller.
CREATE TABLE truck_positions (
  truck_id INTEGER PRIMARY KEY REFERENCES trucks(id),
  lat REAL, lng REAL, heading REAL, speed_mph REAL, ignition TEXT,
  at TEXT, source TEXT
);
