-- v40.29.1: deduplicate imported customer notes.
-- Scope: live type='customer' notes created by 'wex-import'. Group only by customer, whitespace-normalized body
-- and office-only visibility (never merge notes across visibility levels). Ignore job and location.
-- Keep min(created_at, id). Human-edited, flagged and document-linked notes are never changed.
-- Kept notes move to customer level (job_id and location_id NULL). All wex_id values stay on their original rows.
-- D1 applies a migration atomically.

CREATE TABLE IF NOT EXISTS wex_customer_notes_dedupe_backup (
  backup_id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('soft_delete','detach')),
  keeper_id INTEGER NOT NULL,
  id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  location_id INTEGER,
  job_id INTEGER,
  type TEXT NOT NULL,
  body TEXT NOT NULL,
  flagged INTEGER NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  wex_id TEXT,
  document_id INTEGER,
  deleted_at TEXT,
  edited_at TEXT,
  edited_by TEXT,
  office_only INTEGER NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wex_customer_notes_dedupe_backup_wex ON wex_customer_notes_dedupe_backup(wex_id);
CREATE INDEX IF NOT EXISTS wex_customer_notes_dedupe_backup_note ON wex_customer_notes_dedupe_backup(id);

-- Incoming duplicate wex_id values that were skipped by the importer, mapped to the existing customer note.
CREATE TABLE IF NOT EXISTS wex_customer_note_aliases (
  wex_id TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL,
  keeper_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

DROP TABLE IF EXISTS wex_customer_notes_dedupe_plan;
CREATE TABLE wex_customer_notes_dedupe_plan AS
WITH RECURSIVE
scope AS (
 SELECT n.*,
   CASE WHEN n.edited_at IS NOT NULL OR n.edited_by IS NOT NULL OR n.flagged<>0 OR n.document_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity='note' AND a.entity_id=n.id AND a.action IN ('note.edit','note.flag','note.update'))
     THEN 1 ELSE 0 END AS protected,
   replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(n.body,char(9),' '),char(10),' '),char(11),' '),char(12),' '),char(13),' '),char(160),' '),char(5760),' '),char(8192),' '),char(8193),' '),char(8194),' '),char(8195),' '),char(8196),' '),char(8197),' '),char(8198),' '),char(8199),' '),char(8200),' '),char(8201),' '),char(8202),' '),char(8232),' '),char(8233),' '),char(8239),' '),char(8287),' '),char(12288),' '),char(65279),' ') AS initial_body
 FROM notes n
 WHERE n.created_by='wex-import' AND n.type='customer' AND n.deleted_at IS NULL
),
collapse(id,customer_id,office_only,created_at,protected,b) AS (
 SELECT id,customer_id,office_only,created_at,protected,initial_body FROM scope
 UNION ALL
 SELECT id,customer_id,office_only,created_at,protected,replace(b,'  ',' ') FROM collapse WHERE instr(b,'  ')>0
),
normalized AS (
 SELECT id,customer_id,office_only,created_at,protected,trim(b,' ') AS normalized_body FROM collapse WHERE instr(b,'  ')=0
),
ranked AS (
 SELECT *,
   first_value(id) OVER (PARTITION BY customer_id,office_only,normalized_body ORDER BY created_at ASC,id ASC) AS keeper_id,
   count(*) OVER (PARTITION BY customer_id,office_only,normalized_body) AS copies
 FROM normalized
),
planned AS (
 SELECT n.id,r.keeper_id,r.normalized_body,r.copies,r.protected,
   CASE
     WHEN r.protected=1 THEN 'preserve_edited'
     WHEN n.id<>r.keeper_id THEN 'soft_delete'
     WHEN n.job_id IS NOT NULL OR n.location_id IS NOT NULL THEN 'detach'
     ELSE 'unchanged'
   END AS action
 FROM ranked r JOIN notes n ON n.id=r.id
)
SELECT * FROM planned WHERE action IN ('soft_delete','detach');
CREATE UNIQUE INDEX wex_customer_notes_dedupe_plan_id ON wex_customer_notes_dedupe_plan(id);

INSERT INTO wex_customer_notes_dedupe_backup
 (run_id,action,keeper_id,id,customer_id,location_id,job_id,type,body,flagged,created_by,created_at,wex_id,document_id,deleted_at,edited_at,edited_by,office_only,applied_at)
SELECT lower(hex(randomblob(16))),p.action,p.keeper_id,n.id,n.customer_id,n.location_id,n.job_id,n.type,n.body,n.flagged,n.created_by,n.created_at,n.wex_id,n.document_id,n.deleted_at,n.edited_at,n.edited_by,n.office_only,strftime('%Y-%m-%dT%H:%M:%SZ','now')
FROM wex_customer_notes_dedupe_plan p JOIN notes n ON n.id=p.id
WHERE n.created_by='wex-import' AND n.type='customer' AND n.deleted_at IS NULL
  AND n.edited_at IS NULL AND n.edited_by IS NULL AND n.flagged=0 AND n.document_id IS NULL;

-- Save aliases before changing anything. Original wex_id values remain unique on the soft-deleted rows.
INSERT OR IGNORE INTO wex_customer_note_aliases(wex_id,customer_id,keeper_id)
SELECT n.wex_id,n.customer_id,p.keeper_id
FROM wex_customer_notes_dedupe_plan p JOIN notes n ON n.id=p.id
WHERE p.action='soft_delete' AND n.wex_id IS NOT NULL
  AND n.edited_at IS NULL AND n.edited_by IS NULL AND n.flagged=0 AND n.document_id IS NULL AND n.deleted_at IS NULL;

UPDATE notes SET
 deleted_at=CASE WHEN p.action='soft_delete' THEN strftime('%Y-%m-%dT%H:%M:%SZ','now') ELSE notes.deleted_at END,
 job_id=CASE WHEN p.action='detach' THEN NULL ELSE notes.job_id END,
 location_id=CASE WHEN p.action='detach' THEN NULL ELSE notes.location_id END
FROM wex_customer_notes_dedupe_plan p
WHERE notes.id=p.id
  AND notes.created_by='wex-import' AND notes.type='customer' AND notes.deleted_at IS NULL
  AND notes.edited_at IS NULL AND notes.edited_by IS NULL AND notes.flagged=0 AND notes.document_id IS NULL;

DROP TABLE wex_customer_notes_dedupe_plan;
