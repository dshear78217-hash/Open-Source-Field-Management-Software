-- WEX allows two items on one template to share a label. Key items by wex_id / position / id, not by label.
-- Rebuild checklist_items to drop UNIQUE (checklist_id, label). Existing ids are kept so checklist_results.item_id stays valid.
-- D1 does not persist PRAGMA foreign_keys=OFF across statements, so results are moved aside before items are dropped.

CREATE TABLE checklist_items_new (
  id INTEGER PRIMARY KEY,
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  position INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'checkbox' CHECK (item_type IN ('checkbox','pass_fail','text','number','dropdown')),
  unit TEXT,
  required INTEGER NOT NULL DEFAULT 0,
  help TEXT,
  wex_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  options TEXT
);
INSERT INTO checklist_items_new (id, checklist_id, position, label, item_type, unit, required, help, wex_id, active, options)
  SELECT id, checklist_id, position, label, item_type, unit, required, help, wex_id, active, options FROM checklist_items;

CREATE TABLE checklist_results_hold (
  id INTEGER PRIMARY KEY,
  job_checklist_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  checked INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  value_text TEXT,
  value_number REAL,
  note TEXT,
  completed_by TEXT,
  completed_by_user_id INTEGER,
  completed_at TEXT,
  skipped INTEGER NOT NULL DEFAULT 0
);
INSERT INTO checklist_results_hold (id, job_checklist_id, item_id, checked, result, value_text, value_number, note, completed_by, completed_by_user_id, completed_at, skipped)
  SELECT id, job_checklist_id, item_id, checked, result, value_text, value_number, note, completed_by, completed_by_user_id, completed_at, skipped FROM checklist_results;

DROP TABLE checklist_results;
DROP TABLE checklist_items;
ALTER TABLE checklist_items_new RENAME TO checklist_items;
CREATE INDEX IF NOT EXISTS checklist_items_list ON checklist_items(checklist_id, position);
CREATE UNIQUE INDEX IF NOT EXISTS checklist_items_wex_id ON checklist_items(checklist_id, wex_id) WHERE wex_id IS NOT NULL;

CREATE TABLE checklist_results (
  id INTEGER PRIMARY KEY,
  job_checklist_id INTEGER NOT NULL REFERENCES job_checklists(id),
  item_id INTEGER NOT NULL REFERENCES checklist_items(id),
  checked INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  value_text TEXT,
  value_number REAL,
  note TEXT,
  completed_by TEXT,
  completed_by_user_id INTEGER REFERENCES users(id),
  completed_at TEXT,
  skipped INTEGER NOT NULL DEFAULT 0,
  UNIQUE (job_checklist_id, item_id)
);
INSERT INTO checklist_results (id, job_checklist_id, item_id, checked, result, value_text, value_number, note, completed_by, completed_by_user_id, completed_at, skipped)
  SELECT id, job_checklist_id, item_id, checked, result, value_text, value_number, note, completed_by, completed_by_user_id, completed_at, skipped FROM checklist_results_hold;
DROP TABLE checklist_results_hold;
