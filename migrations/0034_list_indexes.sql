-- 0034: indexes for list/dashboard queries after larger job history (visits, documents, payments, audit).
-- Additive only. APPLY TO LIVE D1 ONLY AFTER A D1 BACKUP, and only when the owner approves the deploy.

CREATE INDEX IF NOT EXISTS documents_job ON documents(job_id);
CREATE INDEX IF NOT EXISTS documents_kind_status ON documents(kind, status);
CREATE INDEX IF NOT EXISTS documents_source ON documents(source_document_id);
CREATE INDEX IF NOT EXISTS documents_customer ON documents(customer_id);
CREATE INDEX IF NOT EXISTS payments_document ON payments(document_id);
CREATE INDEX IF NOT EXISTS line_items_document ON line_items(document_id);
CREATE INDEX IF NOT EXISTS audit_entity_id ON audit_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS jobs_customer ON jobs(customer_id);
CREATE INDEX IF NOT EXISTS jobs_opened_status ON jobs(job_status, status);
CREATE INDEX IF NOT EXISTS notes_customer ON notes(customer_id);
CREATE INDEX IF NOT EXISTS flags_job ON flags(job_id);
