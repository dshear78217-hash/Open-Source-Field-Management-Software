-- Freeze historical card surcharge using the current configuration as an explicit baseline.
-- Existing original historical amounts cannot be reconstructed from a prior mutable setting.
ALTER TABLE documents ADD COLUMN card_surcharge_pct_snapshot REAL;
UPDATE documents SET card_surcharge_pct_snapshot=coalesce((SELECT json_extract(value,'$.card_surcharge_pct') FROM settings WHERE key='workflow' AND json_valid(value)),5) WHERE status NOT IN ('draft','pending_approval');
CREATE TRIGGER documents_snapshot_insert AFTER INSERT ON documents WHEN NEW.status NOT IN ('draft','pending_approval') AND NEW.card_surcharge_pct_snapshot IS NULL BEGIN
 UPDATE documents SET card_surcharge_pct_snapshot=coalesce((SELECT json_extract(value,'$.card_surcharge_pct') FROM settings WHERE key='workflow' AND json_valid(value)),5) WHERE id=NEW.id;
END;
CREATE TRIGGER documents_snapshot_finalize AFTER UPDATE OF status ON documents WHEN NEW.status NOT IN ('draft','pending_approval') AND NEW.card_surcharge_pct_snapshot IS NULL BEGIN
 UPDATE documents SET card_surcharge_pct_snapshot=coalesce((SELECT json_extract(value,'$.card_surcharge_pct') FROM settings WHERE key='workflow' AND json_valid(value)),5) WHERE id=NEW.id;
END;
ALTER TABLE idempotency ADD COLUMN request_hash TEXT;
-- Old cached responses may contain one-time credentials; do not carry them forward.
UPDATE idempotency SET response=NULL;
ALTER TABLE payment_events ADD COLUMN applied_at TEXT;
-- Existing events have already been deduplicated by the old application; reconcile historic ledger independently.
UPDATE payment_events SET applied_at=at;
