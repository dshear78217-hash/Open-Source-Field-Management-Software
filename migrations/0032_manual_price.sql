-- v39: custom-line pricing mode. use_markup 1 = receipt × built markup; 0 = typed price (manual_price=1, flagged for the office).
-- NULL use_markup = legacy / price-book (not applicable). Cost and markup % stay internal and are not stored in these columns.
-- APPLY TO LIVE D1 ONLY AFTER A D1 BACKUP, and only when the owner approves the deploy.
ALTER TABLE line_items ADD COLUMN manual_price INTEGER NOT NULL DEFAULT 0;
ALTER TABLE line_items ADD COLUMN use_markup INTEGER;
