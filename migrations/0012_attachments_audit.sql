-- Fallback bytes for job files when R2 is not bound, plus who uploaded.
ALTER TABLE job_photos ADD COLUMN data BLOB;
ALTER TABLE job_photos ADD COLUMN uploaded_by TEXT;

-- Optional number on the append-only audit log (for filters and History). Existing rows stay valid.
ALTER TABLE audit_log ADD COLUMN entity_number TEXT;
CREATE INDEX IF NOT EXISTS audit_entity ON audit_log(entity, entity_id, id);
CREATE INDEX IF NOT EXISTS audit_actor ON audit_log(actor_name, at);
