-- v40.34.0: additive upgrade. No existing invoice, ledger movement, balance, or price is updated.
-- A baseline protects all existing billed quantities (including previously untracked parts).
CREATE TABLE inventory_invoice_baselines (
  job_id INTEGER NOT NULL,
  price_book_id INTEGER NOT NULL,
  billed_milli INTEGER NOT NULL,
  manual_credit_milli INTEGER NOT NULL DEFAULT 0,
  through_movement_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(job_id,price_book_id)
);
CREATE INDEX inventory_movements_job_part ON inventory_movements(job_id,price_book_id,id);
CREATE VIEW inventory_live_billed AS
 SELECT d.job_id,l.price_book_id,CAST(round(sum(l.qty)*1000) AS INTEGER) billed_milli
 FROM line_items l JOIN documents d ON d.id=l.document_id
 WHERE d.job_id IS NOT NULL AND l.price_book_id IS NOT NULL AND l.qty>0
 AND d.kind='invoice' AND d.status NOT IN ('void','canceled') AND d.wex_id IS NULL AND l.wex_line_id IS NULL
 GROUP BY d.job_id,l.price_book_id;
CREATE VIEW inventory_manual_net AS
 SELECT job_id,price_book_id,sum(CASE WHEN movement_type='consume' THEN quantity_milli ELSE -quantity_milli END) manual_milli
 FROM inventory_movements WHERE job_id IS NOT NULL AND movement_type IN ('consume','return')
 AND request_key NOT LIKE 'inv:%' AND request_key NOT LIKE 'inv2:%'
 GROUP BY job_id,price_book_id;
INSERT INTO inventory_invoice_baselines
 SELECT b.job_id,b.price_book_id,b.billed_milli,min(b.billed_milli,max(0,coalesce(m.manual_milli,0))),
 coalesce((SELECT max(id) FROM inventory_movements),0)
 FROM inventory_live_billed b LEFT JOIN inventory_manual_net m ON m.job_id=b.job_id AND m.price_book_id=b.price_book_id;
-- Existing shortage records remain visible but may not trigger automatic historical deductions.
ALTER TABLE inventory_shortages ADD COLUMN review_required INTEGER NOT NULL DEFAULT 1;
CREATE TABLE inventory_upgrade_review (
 id INTEGER PRIMARY KEY, job_id INTEGER, price_book_id INTEGER,
 category TEXT NOT NULL, billed_milli INTEGER, ledger_milli INTEGER, detail TEXT
);
INSERT INTO inventory_upgrade_review(job_id,price_book_id,category,billed_milli,ledger_milli,detail)
 SELECT b.job_id,b.price_book_id,'legacy_invoice_stock',b.billed_milli,coalesce(m.net,0),
 'Historical billed and recorded net usage differ. Review physical stock; no balance was changed.'
 FROM inventory_live_billed b JOIN inventory_items i ON i.price_book_id=b.price_book_id
 LEFT JOIN (SELECT job_id,price_book_id,sum(CASE WHEN movement_type='consume' THEN quantity_milli ELSE -quantity_milli END) net
 FROM inventory_movements WHERE movement_type IN ('consume','return') GROUP BY job_id,price_book_id) m
 ON m.job_id=b.job_id AND m.price_book_id=b.price_book_id WHERE b.billed_milli<>coalesce(m.net,0);
INSERT INTO inventory_upgrade_review(job_id,price_book_id,category,billed_milli,ledger_milli,detail)
 SELECT job_id,price_book_id,'legacy_shortage',target_milli,deducted_milli,'Existing shortage held for manual review.' FROM inventory_shortages;
INSERT INTO inventory_upgrade_review(job_id,category,detail)
 SELECT job_id,'legacy_receipt','Incomplete receipt #'||id||'; inspect price updates and stock before re-entering.' FROM receipt_scans WHERE stock_applied=0;
-- A transaction assertion. Every writer removes its guard before commits.
CREATE TABLE inventory_write_guard (ok INTEGER NOT NULL CHECK(ok=1));
-- Track an item's existing billed amount on first activation, never deduct older invoices retroactively.
CREATE TRIGGER inventory_baseline_on_track AFTER INSERT ON inventory_items WHEN NEW.active=1 BEGIN
 INSERT INTO inventory_invoice_baselines
 SELECT b.job_id,b.price_book_id,b.billed_milli,min(b.billed_milli,max(0,coalesce(m.manual_milli,0))),coalesce((SELECT max(id) FROM inventory_movements),0)
 FROM inventory_live_billed b LEFT JOIN inventory_manual_net m ON m.job_id=b.job_id AND m.price_book_id=b.price_book_id
 WHERE b.price_book_id=NEW.price_book_id ON CONFLICT(job_id,price_book_id) DO NOTHING;
END;
CREATE TRIGGER inventory_baseline_on_reactivate AFTER UPDATE OF active ON inventory_items WHEN OLD.active=0 AND NEW.active=1 BEGIN
 INSERT INTO inventory_invoice_baselines
 SELECT b.job_id,b.price_book_id,b.billed_milli,min(b.billed_milli,max(0,coalesce(m.manual_milli,0))),coalesce((SELECT max(id) FROM inventory_movements),0)
 FROM inventory_live_billed b LEFT JOIN inventory_manual_net m ON m.job_id=b.job_id AND m.price_book_id=b.price_book_id
 WHERE b.price_book_id=NEW.price_book_id ON CONFLICT(job_id,price_book_id) DO UPDATE SET billed_milli=excluded.billed_milli,manual_credit_milli=excluded.manual_credit_milli,through_movement_id=excluded.through_movement_id;
END;
-- Preserve attribution on the separate table; do not bypass the existing immutable ledger triggers.
CREATE TABLE inventory_movement_attribution (
 movement_id INTEGER PRIMARY KEY REFERENCES inventory_movements(id),
 tech_id INTEGER, truck_id INTEGER, inferred INTEGER NOT NULL DEFAULT 0
);
CREATE VIEW inventory_movement_identity AS
 SELECT m.id,
 coalesce(CASE WHEN a.role='tech' AND m.request_key NOT LIKE 'inv:%' AND m.request_key NOT LIKE 'inv2:%' THEN a.id END,
 (SELECT vt.user_id FROM job_visit_techs vt WHERE vt.visit_id=d.visit_id ORDER BY vt.user_id LIMIT 1),
 (SELECT vt.user_id FROM job_visits v JOIN job_visit_techs vt ON vt.visit_id=v.id WHERE v.job_id=m.job_id AND v.deleted_at IS NULL ORDER BY v.seq DESC,vt.user_id LIMIT 1),
 j.tech_id,CASE WHEN a.role='tech' THEN a.id END) tech_id,
 coalesce(sf.truck_id,st.truck_id) physical_truck_id
 FROM inventory_movements m LEFT JOIN documents d ON d.id=m.document_id LEFT JOIN jobs j ON j.id=m.job_id
 LEFT JOIN users a ON a.id=m.actor_id LEFT JOIN inventory_sites sf ON sf.id=m.from_site_id LEFT JOIN inventory_sites st ON st.id=m.to_site_id
 WHERE m.movement_type IN ('consume','return') AND m.job_id IS NOT NULL;
INSERT INTO inventory_movement_attribution(movement_id,tech_id,truck_id,inferred)
 SELECT x.id,x.tech_id,coalesce(x.physical_truck_id,u.truck_id),1 FROM inventory_movement_identity x LEFT JOIN users u ON u.id=x.tech_id;
CREATE TRIGGER inventory_capture_attribution AFTER INSERT ON inventory_movements WHEN NEW.movement_type IN ('consume','return') AND NEW.job_id IS NOT NULL BEGIN
 INSERT INTO inventory_movement_attribution(movement_id,tech_id,truck_id,inferred)
 SELECT x.id,x.tech_id,coalesce(x.physical_truck_id,u.truck_id),0 FROM inventory_movement_identity x LEFT JOIN users u ON u.id=x.tech_id WHERE x.id=NEW.id;
END;
CREATE TABLE inventory_restock_carry (
 group_key TEXT NOT NULL,price_book_id INTEGER NOT NULL,quantity_milli INTEGER NOT NULL CHECK(quantity_milli>0),
 jobs_json TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(group_key,price_book_id)
);
-- Enforce the inventory-off setting at the write boundary as well as in the UI/API.
CREATE TRIGGER inventory_module_disabled_guard BEFORE INSERT ON inventory_movements
 WHEN coalesce((SELECT CASE WHEN json_valid(value) THEN coalesce(json_extract(value,'$.inventory'),1) ELSE 0 END FROM settings WHERE key='operations_modules'),1)=0
 BEGIN SELECT RAISE(ABORT,'inventory tracking is disabled'); END;
-- Make the Jobs page's work-date lookup/indexed visit filters cheaper without changing records.
CREATE INDEX IF NOT EXISTS job_visits_live_job_day ON job_visits(job_id,sched_date) WHERE deleted_at IS NULL AND status<>'canceled';
CREATE INDEX IF NOT EXISTS job_visits_present_job ON job_visits(job_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS documents_job_kind_status ON documents(job_id,kind,status);
