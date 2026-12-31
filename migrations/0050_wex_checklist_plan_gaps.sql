-- v40.31.0: WEX gaps for checklists and maintenance plans. Add-only (new nullable columns; no existing data changes).
-- imported_status: the completion status WEX gave an imported checklist instance ('complete' | 'incomplete').
--   When WEX marked an imported checklist complete, FSM shows it complete even if the FSM template has extra items WEX never answered.
ALTER TABLE job_checklists ADD COLUMN imported_status TEXT DEFAULT NULL;
-- Maintenance plan details that WEX records but FSM had no place for.
ALTER TABLE agreements ADD COLUMN plan_notes TEXT DEFAULT NULL;          -- WEX plan description / notes
ALTER TABLE agreements ADD COLUMN contract_terms TEXT DEFAULT NULL;      -- WEX contract terms text
ALTER TABLE agreements ADD COLUMN visit_count INTEGER DEFAULT NULL;      -- visits included in the plan (WEX appointment promises / visits)
ALTER TABLE agreements ADD COLUMN visits_remaining INTEGER DEFAULT NULL; -- visits still left on the plan
ALTER TABLE agreements ADD COLUMN payments_applied REAL DEFAULT NULL;    -- WEX payments applied to the plan
ALTER TABLE agreements ADD COLUMN remaining_balance REAL DEFAULT NULL;   -- WEX contract balance
