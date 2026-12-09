-- v39: tax-exempt flag on customers and documents.
-- Additive only. APPLY TO LIVE D1 ONLY AFTER A D1 BACKUP, and only when the owner approves the deploy.
-- customers.tax_exempt = 1 means new invoices for that customer start tax exempt.
-- documents.tax_exempt = 1 means this invoice/proposal is tax exempt (tax computed as 0; the stored tax_rate is kept so turning the flag off restores it).
ALTER TABLE customers ADD COLUMN tax_exempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN tax_exempt INTEGER NOT NULL DEFAULT 0;
