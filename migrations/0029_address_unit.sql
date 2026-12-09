-- v34: separate "Unit#" for addresses, and a flag for the customer's main location.
-- Additive only: nullable unit columns + is_main with default 0. No backfill here.
-- locations.unit          : unit / apt / suite / space for a service location (locations.address = street only)
-- customers.billing_unit  : unit for the customer's billing address (customers.billing_address = street only)
-- locations.is_main       : 1 = this location is the customer's main address, which is the same as
--                           the billing address on the customer profile. Service (sub) locations are 0.
-- Existing rows that have a unit inside the street line are split by the SEPARATE script
-- scripts/backfill-address-units.mjs (dry run by default; not part of this migration).
-- is_main is set by the app when a main/billing address is saved; existing rows stay 0 until then.
-- The app treats a lone location, or a location that matches billing, as the main address even if
-- is_main is still 0, so live data does not need a backfill before the feature works.
ALTER TABLE locations ADD COLUMN unit TEXT;
ALTER TABLE customers ADD COLUMN billing_unit TEXT;
ALTER TABLE locations ADD COLUMN is_main INTEGER NOT NULL DEFAULT 0;
