-- v35: soft-delete and an edited marker on notes. Copy leftover customers.notes
-- (the old single profile text box) into regular customer notes, then clear the column.
-- Additive only. CB-38 and later work must use migration 0031 or higher.

ALTER TABLE notes ADD COLUMN deleted_at TEXT;
ALTER TABLE notes ADD COLUMN edited_at TEXT;
ALTER TABLE notes ADD COLUMN edited_by TEXT;

INSERT INTO notes (customer_id, location_id, job_id, type, body, flagged, created_by, created_at)
SELECT c.id, NULL, NULL, 'customer', trim(c.notes), 0, 'system:profile-notes', strftime('%Y-%m-%dT%H:%M:%SZ','now')
FROM customers c
WHERE c.notes IS NOT NULL AND trim(c.notes) != ''
  AND NOT EXISTS (
    SELECT 1 FROM notes n
    WHERE n.customer_id = c.id AND n.type = 'customer' AND n.job_id IS NULL
      AND n.deleted_at IS NULL AND trim(n.body) = trim(c.notes)
  );

UPDATE customers SET notes = NULL
WHERE notes IS NOT NULL AND trim(notes) != '';
