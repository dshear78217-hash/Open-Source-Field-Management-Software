-- v40.27.0: customer profile contacts. Add-only.
-- Tenant and property manager profile contacts use existing contacts rows.
ALTER TABLE customers ADD COLUMN maintenance_contact_name TEXT DEFAULT NULL;
ALTER TABLE customers ADD COLUMN maintenance_contact_phone TEXT DEFAULT NULL;
ALTER TABLE customers ADD COLUMN main_contact_name TEXT DEFAULT NULL;
ALTER TABLE customers ADD COLUMN main_contact_role TEXT DEFAULT NULL
  CHECK (main_contact_role IS NULL OR main_contact_role IN ('homeowner','tenant','maintenance','manager','none'));
