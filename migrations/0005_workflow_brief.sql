-- From docs/workflow-brief.md: contacts with roles, access codes, checklists, parts photos, webhooks, time clock, internal chat.
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  location_id INTEGER REFERENCES locations(id),
  job_id INTEGER REFERENCES jobs(id),          -- NULL = standing contact for the customer/location, set = only for this job
  role TEXT NOT NULL CHECK (role IN ('customer','spouse','tenant','property_manager','on_site','billing','other')),
  name TEXT NOT NULL, phone TEXT, email TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX contacts_job ON contacts(job_id);
CREATE INDEX contacts_cust ON contacts(customer_id);
ALTER TABLE jobs ADD COLUMN access_code TEXT;       -- dedicated field: gate / door / lockbox codes
ALTER TABLE jobs ADD COLUMN access_notes TEXT;

ALTER TABLE agents ADD COLUMN signature TEXT NOT NULL DEFAULT 'Entered By Work Flow.';   -- appended to every note/flag/invoice note this agent writes
ALTER TABLE documents ADD COLUMN notify_customer INTEGER NOT NULL DEFAULT 0;             -- always 0; customer notify can't be enabled by agents

ALTER TABLE price_book ADD COLUMN sku TEXT;
ALTER TABLE price_book ADD COLUMN aliases TEXT;      -- comma list searched with the name ("ser", "service call")
ALTER TABLE price_book ADD COLUMN labor_tier TEXT;   -- T1 | T2 | T3
ALTER TABLE price_book ADD COLUMN rule TEXT;         -- e.g. 'only_if_tech_says'  (T2/T3 labor)
CREATE TABLE checklists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  applies_to_types TEXT,       -- comma list of job types that get it automatically, e.g. 'maintenance'
  items TEXT NOT NULL          -- JSON array of strings
);
CREATE TABLE job_checklists (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  state TEXT NOT NULL DEFAULT '{}',    -- JSON {"0":true,...}
  UNIQUE(job_id, checklist_id)
);
ALTER TABLE job_photos ADD COLUMN kind TEXT NOT NULL DEFAULT 'photo';   -- photo | nameplate | part
ALTER TABLE job_photos ADD COLUMN note TEXT;

CREATE TABLE webhook_subscriptions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '*',   -- comma list or *
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE webhook_deliveries (
  id INTEGER PRIMARY KEY,
  subscription_id INTEGER NOT NULL REFERENCES webhook_subscriptions(id),
  event TEXT NOT NULL, payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | delivered | failed
  attempts INTEGER NOT NULL DEFAULT 0, response_code INTEGER, error TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')), last_attempt TEXT
);

CREATE TABLE time_punches (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL CHECK (type IN ('in','out')),
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  lat REAL, lng REAL, accuracy_m REAL, at_shop INTEGER,   -- at_shop: 1/0 when a location was given, NULL if not
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','office')),
  reason TEXT, entered_by TEXT        -- office-entered punches require a reason; job status changes never touch punches
);
CREATE INDEX punches_user ON time_punches(user_id, at);
INSERT INTO settings (key,value) VALUES ('timeclock','{"require_shop_geofence":false}');

CREATE TABLE chat_threads (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE chat_members (thread_id INTEGER NOT NULL REFERENCES chat_threads(id), user_id INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY (thread_id, user_id));
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES chat_threads(id),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('user','integration')),
  sender_user_id INTEGER REFERENCES users(id),    -- set for people only; integrations NEVER post as a tech
  sender_name TEXT NOT NULL,                       -- shown to everyone, e.g. "Work Flow (assistant)"
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','retracted')),
  approved_by TEXT,        -- a person must approve the exact wording before an integration draft can be sent
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')), sent_at TEXT
);
CREATE INDEX chat_thread ON chat_messages(thread_id, id);

-- Status change confirmations (diff -> explicit confirm). Nothing is applied by closing a dialog.
INSERT INTO settings (key,value) VALUES ('status_confirm','{"required_for_users":true}');
