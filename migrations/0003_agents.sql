-- AI-agent access: API keys, audit log, idempotency, rate limiting.
CREATE TABLE agents (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT,                -- first chars of the key, shown in the admin page
  key_hash TEXT UNIQUE,           -- SHA-256 hex of the full key; the key itself is never stored
  access_client_id TEXT UNIQUE,   -- optional: Cloudflare Access service token Client ID
  scopes TEXT NOT NULL DEFAULT 'read',  -- comma list of read,schedule,invoice
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  last_used_at TEXT
);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  actor_type TEXT NOT NULL,       -- user | agent | verizon | system
  actor_name TEXT NOT NULL,
  agent_id INTEGER, via TEXT,     -- rest | mcp | ui
  action TEXT NOT NULL, entity TEXT, entity_id INTEGER, detail TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX audit_at ON audit_log(at);
CREATE TABLE idempotency (
  key TEXT NOT NULL, actor TEXT NOT NULL, status INTEGER, response TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (actor, key)
);
CREATE TABLE rate_limits (actor TEXT NOT NULL, window TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (actor, window));
INSERT INTO settings (key,value) VALUES ('agents','{"require_approval":true,"rate_limit_per_min":60}');
