-- v40.37.0: idempotent manual payments and customer creates, plus refund dates for historical Money reports.
-- Add-only. Existing payments, refunds, customers, and invoices stay in place.

ALTER TABLE payments ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key
  ON payments(idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';

CREATE TABLE IF NOT EXISTS payment_refunds (
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  amount REAL NOT NULL,
  refunded_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX IF NOT EXISTS payment_refunds_payment ON payment_refunds(payment_id, refunded_at);

INSERT INTO payment_refunds (payment_id, amount, refunded_at)
SELECT p.id, p.refunded_amount,
  coalesce(
    (SELECT date(e.at, '-7 hours') FROM payment_events e
      WHERE e.payment_id = p.id AND (e.type LIKE '%refund%')
      ORDER BY e.id DESC LIMIT 1),
    date('now', '-7 hours')
  )
FROM payments p
WHERE coalesce(p.refunded_amount, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.payment_id = p.id);

CREATE TABLE IF NOT EXISTS customer_create_keys (
  idempotency_key TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
