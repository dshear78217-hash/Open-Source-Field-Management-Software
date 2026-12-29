-- v40.25.0: allow multiple instances of one checklist template on a job.
-- Rebuild job_checklists to remove UNIQUE(job_id, checklist_id). Preserve all ids and existing data.
-- D1 does not persist PRAGMA foreign_keys=OFF, so dependent rows are saved and restored.

CREATE TABLE job_checklists_new (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  state TEXT NOT NULL DEFAULT '{}',
  wex_id TEXT,
  document_id INTEGER REFERENCES documents(id),
  status TEXT NOT NULL DEFAULT 'open',
  completed_by TEXT,
  completed_at TEXT,
  created_at TEXT,
  created_by TEXT,
  comment TEXT
);
INSERT INTO job_checklists_new (id,job_id,checklist_id,state,wex_id,document_id,status,completed_by,completed_at,created_at,created_by,comment)
  SELECT id,job_id,checklist_id,state,wex_id,document_id,status,completed_by,completed_at,created_at,created_by,comment FROM job_checklists;

CREATE TABLE checklist_results_hold AS SELECT * FROM checklist_results;
CREATE TABLE job_checklist_docs_hold AS SELECT * FROM job_checklist_docs;

DROP TABLE checklist_results;
DROP TABLE job_checklist_docs;
DROP TABLE job_checklists;

ALTER TABLE job_checklists_new RENAME TO job_checklists;
CREATE UNIQUE INDEX job_checklists_wex_id ON job_checklists(wex_id) WHERE wex_id IS NOT NULL;
CREATE INDEX job_checklists_job_template ON job_checklists(job_id, checklist_id);
-- Legacy entries without a WEX id still cannot create repeated untagged instances.
CREATE UNIQUE INDEX job_checklists_untagged ON job_checklists(job_id, checklist_id) WHERE wex_id IS NULL OR trim(wex_id)='';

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
INSERT INTO checklist_results (id,job_checklist_id,item_id,checked,result,value_text,value_number,note,completed_by,completed_by_user_id,completed_at,skipped)
  SELECT id,job_checklist_id,item_id,checked,result,value_text,value_number,note,completed_by,completed_by_user_id,completed_at,skipped FROM checklist_results_hold;

CREATE TABLE job_checklist_docs (
  job_checklist_id INTEGER NOT NULL REFERENCES job_checklists(id),
  document_id INTEGER NOT NULL REFERENCES documents(id),
  PRIMARY KEY (job_checklist_id, document_id)
);
INSERT INTO job_checklist_docs (job_checklist_id,document_id)
  SELECT job_checklist_id,document_id FROM job_checklist_docs_hold;

DROP TABLE checklist_results_hold;
DROP TABLE job_checklist_docs_hold;
