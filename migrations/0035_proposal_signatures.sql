-- 0035: customer signature on a proposal (estimate). One row per proposal. Additive only; no existing data changes.
-- APPLY TO LIVE D1 ONLY AFTER A D1 BACKUP, and only when the owner approves the deploy.
CREATE TABLE IF NOT EXISTS proposal_signatures (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id   INTEGER NOT NULL REFERENCES documents(id),
  signer_name   TEXT NOT NULL,
  signature_png TEXT,                       -- data:image/png;base64,... (capped ~200KB by the API)
  strokes       TEXT,                       -- JSON vector strokes (0..1 coords) used to draw the signature on the PDF
  signed_at     TEXT NOT NULL,              -- ISO UTC
  method        TEXT NOT NULL DEFAULT 'link',   -- 'link' (public view link) | 'tech_phone' (Sign now on the tech's phone)
  captured_by   TEXT,                       -- staff label when signed on a tech/office device
  ip            TEXT,
  user_agent    TEXT,
  token_id      INTEGER,                    -- invoice_view_tokens.id when signed through the link
  total         REAL,                       -- proposal total the customer saw
  doc_hash      TEXT                        -- SHA-256 of the lines + total at signing time
);
CREATE UNIQUE INDEX IF NOT EXISTS proposal_signatures_doc ON proposal_signatures(document_id);
