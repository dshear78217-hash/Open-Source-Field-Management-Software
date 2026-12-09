-- Invoice notes belong to ONE invoice (documents.id). Job notes stay on one job; customer notes (type 'customer') travel across jobs.
-- Add-only. Existing invoice notes that sit on a job with exactly one invoice/proposal-invoice are linked to it; the rest stay
-- job-linked (document_id NULL) and are shown on that job's Invoices screen until someone files them.
ALTER TABLE notes ADD COLUMN document_id INTEGER REFERENCES documents(id);
CREATE INDEX IF NOT EXISTS notes_doc ON notes(document_id);
UPDATE notes SET document_id = (SELECT d.id FROM documents d WHERE d.job_id = notes.job_id AND d.kind = 'invoice')
 WHERE type = 'invoice' AND job_id IS NOT NULL AND document_id IS NULL
   AND (SELECT count(*) FROM documents d WHERE d.job_id = notes.job_id AND d.kind = 'invoice') = 1;
