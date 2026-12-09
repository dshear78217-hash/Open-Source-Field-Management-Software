-- Human-readable job and document numbers. Does not drop data or change WEX alignment columns.
CREATE TABLE IF NOT EXISTS number_sequences (
  name TEXT PRIMARY KEY,
  next_value INTEGER NOT NULL
);

ALTER TABLE jobs ADD COLUMN job_number TEXT;

-- Backfill existing jobs in creation order (id). Safe if the table is empty.
UPDATE jobs
   SET job_number = 'J-' || (10000 + (SELECT COUNT(*) FROM jobs j2 WHERE j2.id <= jobs.id))
 WHERE job_number IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS jobs_job_number ON jobs(job_number);

INSERT INTO number_sequences(name, next_value)
SELECT 'job', COALESCE((SELECT MAX(CAST(substr(job_number, 3) AS INTEGER)) FROM jobs), 10000) + 1
WHERE NOT EXISTS (SELECT 1 FROM number_sequences WHERE name='job');

-- Relabel invoices/estimates from the job number: INV-10001, INV-10001-2, EST-10001, ...
-- Does not touch pay_method, tax, lines, or other WEX-alignment columns.
UPDATE documents
   SET number = (
     SELECT CASE
       WHEN x.n <= 1 THEN x.prefix || '-' || x.seq
       ELSE x.prefix || '-' || x.seq || '-' || x.n
     END
     FROM (
       SELECT d2.id,
         CASE d2.kind WHEN 'invoice' THEN 'INV' ELSE 'EST' END AS prefix,
         substr(j.job_number, 3) AS seq,
         (SELECT COUNT(*) FROM documents d3
           WHERE d3.job_id = d2.job_id AND d3.kind = d2.kind AND d3.id <= d2.id) AS n
       FROM documents d2
       JOIN jobs j ON j.id = d2.job_id
       WHERE d2.id = documents.id
     ) x
   )
 WHERE job_id IS NOT NULL;

UPDATE documents
   SET number = (
     SELECT CASE
       WHEN x.n <= 1 THEN x.prefix || '-C' || x.cid
       ELSE x.prefix || '-C' || x.cid || '-' || x.n
     END
     FROM (
       SELECT d2.id,
         CASE d2.kind WHEN 'invoice' THEN 'INV' ELSE 'EST' END AS prefix,
         d2.customer_id AS cid,
         (SELECT COUNT(*) FROM documents d3
           WHERE d3.customer_id = d2.customer_id AND d3.kind = d2.kind AND d3.job_id IS NULL AND d3.id <= d2.id) AS n
       FROM documents d2
       WHERE d2.id = documents.id
     ) x
   )
 WHERE job_id IS NULL;
