-- Opt-in: files marked customer_visible = 1 and linked to a document (files.document_id) appear on that
-- document's public customer view and in its email. Default 0 = staff-only, so every existing file stays private.
ALTER TABLE files ADD COLUMN customer_visible INTEGER NOT NULL DEFAULT 0;
