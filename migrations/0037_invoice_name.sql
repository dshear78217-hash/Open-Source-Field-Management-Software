-- v40.5 invoice name (a short title shown in lists and the invoice header). Add-only.
ALTER TABLE documents ADD COLUMN invoice_name TEXT;
