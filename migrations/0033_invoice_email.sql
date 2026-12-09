-- v40: invoice email templates (mailto:) and time-limited public view/pay tokens.
-- The app does not send email. Office opens their own mail app with a prefilled draft.
-- Token hashes only are stored (raw token is shown once in the draft). Voiding an invoice revokes its tokens.
-- Additive only. APPLY TO LIVE D1 ONLY AFTER A D1 BACKUP, and only when the owner approves the deploy.
-- PAYMENTS_PROVIDER is not changed by this migration.

CREATE TABLE invoice_view_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  created_by TEXT
);
CREATE INDEX idx_invoice_view_tokens_doc ON invoice_view_tokens(document_id);

INSERT OR IGNORE INTO settings (key,value) VALUES ('invoice_email', '{
  "from_name":"Your Company",
  "reply_to":"",
  "subject":"Invoice {invoice_number} from Your Company",
  "body":"Hi {customer_name},\n\nThanks for choosing Your Company. Here is your invoice {invoice_number}{job}.\n\nView or pay your invoice here:\n{link}\n\nTotal: {total}\n\nThank you,\nYour Company"
}');
