-- Alignment with how the shop uses WEX FSM.
CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  location_id INTEGER REFERENCES locations(id),
  job_id INTEGER REFERENCES jobs(id),
  type TEXT NOT NULL CHECK (type IN ('initial_call','call','job','customer','invoice')),
  body TEXT NOT NULL,
  flagged INTEGER NOT NULL DEFAULT 0,       -- red flag icon (job notes)
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX notes_job ON notes(job_id);
CREATE INDEX notes_loc ON notes(location_id);
CREATE TABLE flags (               -- follow-ups
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  type TEXT NOT NULL CHECK (type IN ('Additional Services Needed','Awaiting Duct Measurements','Awaiting Electrical Upgrade','Awaiting Equipment','Awaiting for a Response','General','Part Order','Payment Collection','Portable Pick Up','Proposal','Reschedule')),
  assignee_id INTEGER NOT NULL REFERENCES users(id),
  due_date TEXT NOT NULL,
  complete INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE TABLE price_book (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'service' CHECK (kind IN ('service','part','checklist')),
  regular_price REAL,              -- NULL = price unknown (placeholder; office must set)
  lower_price REAL,                -- ~5% lower: maintenance-plan customers and cash payers only
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
ALTER TABLE line_items ADD COLUMN price_book_id INTEGER REFERENCES price_book(id);
ALTER TABLE line_items ADD COLUMN price_tier TEXT;        -- regular | lower | custom
ALTER TABLE line_items ADD COLUMN receipt_cost REAL;      -- parts bought for the job
ALTER TABLE documents ADD COLUMN pay_method TEXT;         -- NULL | check | cash | card | plan  (card adds 5%)
-- Dictated invoice drafts wait here until the tech approves; nothing touches the invoice before that.
CREATE TABLE invoice_drafts (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  transcript TEXT,
  lines TEXT NOT NULL,             -- JSON [{price_book_id?,description,qty,unit_price,receipt_cost?,tier}]
  note TEXT,
  questions TEXT,                  -- JSON list of things the drafter was unsure about
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected')),
  drafted_by TEXT, approved_by TEXT, document_id INTEGER,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
INSERT INTO settings (key,value) VALUES ('notifications','{"customer_texts":false,"customer_emails":false}');
INSERT INTO settings (key,value) VALUES ('workflow','{"next_job_en_route":true,"prompt_invoice_dictation":true,"show_purchase_order":false,"card_surcharge_pct":5,"lower_price_pct":5}');
