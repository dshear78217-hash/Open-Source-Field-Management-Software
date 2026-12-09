-- v32: card / wallet payments through the shop's own processor (hosted checkout only; the app never sees card numbers).
-- Additive only. Runs once through `wrangler d1 migrations apply` (D1 records it in d1_migrations), so the plain
-- ALTER TABLE ... ADD COLUMN list below is safe: it never runs twice on the same database. Nothing is dropped or rebuilt.
CREATE TABLE IF NOT EXISTS payment_sessions (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  provider TEXT NOT NULL,
  provider_session_id TEXT,            -- latest checkout / link / order id at the provider
  provider_refs TEXT,                  -- JSON list of every provider id minted for this link (short-lived hosted pages are re-minted on open)
  token TEXT NOT NULL UNIQUE,          -- unguessable public token for /pay/{token}
  url TEXT,                            -- hosted checkout / payment link URL (latest)
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL DEFAULT 'open', -- open | succeeded | partial | failed | canceled | expired
  wallet TEXT,
  mode TEXT NOT NULL,                  -- test | live
  expires_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS payment_sessions_doc ON payment_sessions(document_id, created_at);
CREATE INDEX IF NOT EXISTS payment_sessions_psid ON payment_sessions(provider, provider_session_id);

CREATE TABLE IF NOT EXISTS payment_events (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payment_id INTEGER REFERENCES payments(id),
  session_id INTEGER REFERENCES payment_sessions(id),
  mode TEXT,
  detail TEXT,                         -- short redacted summary only (never a raw payload)
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (provider, event_id)
);

ALTER TABLE payments ADD COLUMN provider TEXT;              -- stripe | square | paypal | authorizenet | clover | helcim | manual (NULL = recorded before v32)
ALTER TABLE payments ADD COLUMN provider_payment_id TEXT;
ALTER TABLE payments ADD COLUMN session_id INTEGER REFERENCES payment_sessions(id);
ALTER TABLE payments ADD COLUMN wallet TEXT;                -- card | apple_pay | google_pay | paypal | venmo | cash_app_pay | square_pay | other
ALTER TABLE payments ADD COLUMN mode TEXT NOT NULL DEFAULT 'live';
ALTER TABLE payments ADD COLUMN status TEXT NOT NULL DEFAULT 'succeeded'; -- succeeded | refunded | partially_refunded
ALTER TABLE payments ADD COLUMN refunded_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'usd';
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_pid ON payments(provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;

INSERT OR IGNORE INTO settings (key,value) VALUES ('payments_provider', '"off"');
INSERT OR IGNORE INTO settings (key,value) VALUES ('payments_mode', '"test"');
INSERT OR IGNORE INTO settings (key,value) VALUES ('payments_wallets', '{}');
INSERT OR IGNORE INTO settings (key,value) VALUES ('payments_settings', '{}');
INSERT OR IGNORE INTO settings (key,value) VALUES ('payments_status', '{}');
