-- v40.3 Maintenance plans (PPP): two visits a year in customer-picked windows. Add-only.
-- summer_window / winter_window: two-digit month the customer picked ('04'..'09' summer, '10'..'03' winter).
-- alert_days: how many days before next_visit_due the office alert fires (default 14).
-- alert_ack_for: the next_visit_due the office already acknowledged (shared by all office staff).
ALTER TABLE agreements ADD COLUMN summer_window TEXT;
ALTER TABLE agreements ADD COLUMN winter_window TEXT;
ALTER TABLE agreements ADD COLUMN alert_days INTEGER NOT NULL DEFAULT 14;
ALTER TABLE agreements ADD COLUMN alert_ack_for TEXT;
ALTER TABLE agreements ADD COLUMN enrolled_by TEXT;
ALTER TABLE agreements ADD COLUMN enrolled_at TEXT;
CREATE INDEX IF NOT EXISTS idx_agreements_customer_active ON agreements(customer_id, active);
CREATE INDEX IF NOT EXISTS idx_agreements_due ON agreements(active, next_visit_due);
