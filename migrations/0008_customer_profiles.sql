-- Deep customer profiles: type, tags, payment preference, alerts, PM relationships, custom fields, richer equipment, unit service history, message log.
ALTER TABLE customers ADD COLUMN customer_type TEXT NOT NULL DEFAULT 'residential';  -- residential | commercial | property_manager
ALTER TABLE customers ADD COLUMN tags TEXT;                    -- comma separated
ALTER TABLE customers ADD COLUMN preferred_payment TEXT;       -- cash | check | card | ach | invoice  (cash/check use the lower price tier, card adds the surcharge)
ALTER TABLE customers ADD COLUMN preferred_contact TEXT;       -- call | text | email
ALTER TABLE customers ADD COLUMN do_not_service INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN alert_note TEXT;              -- red banner shown on every page that shows this customer
ALTER TABLE customers ADD COLUMN managed_by INTEGER REFERENCES customers(id);   -- property-manager company that manages this customer's property
ALTER TABLE customers ADD COLUMN bill_to_managed INTEGER NOT NULL DEFAULT 0;    -- 1 = invoices go to the property manager
ALTER TABLE customers ADD COLUMN custom_fields TEXT;           -- JSON object, free-form
ALTER TABLE customers ADD COLUMN customer_since TEXT;

ALTER TABLE locations ADD COLUMN access_code TEXT;
ALTER TABLE locations ADD COLUMN access_notes TEXT;
ALTER TABLE locations ADD COLUMN property_type TEXT;           -- house | apartment | office | retail | other

ALTER TABLE contacts ADD COLUMN preferred_contact TEXT;        -- call | text | email

ALTER TABLE equipment ADD COLUMN warranty_end TEXT;
ALTER TABLE equipment ADD COLUMN filter_size TEXT;
ALTER TABLE equipment ADD COLUMN refrigerant TEXT;
ALTER TABLE equipment ADD COLUMN tonnage REAL;
ALTER TABLE job_photos ADD COLUMN equipment_id INTEGER REFERENCES equipment(id);   -- nameplate/unit photo linked to a unit

CREATE TABLE job_equipment (job_id INTEGER NOT NULL REFERENCES jobs(id), equipment_id INTEGER NOT NULL REFERENCES equipment(id), PRIMARY KEY (job_id, equipment_id));
CREATE TABLE customer_messages (  -- log of texts, emails and calls with the customer
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), job_id INTEGER REFERENCES jobs(id),
  channel TEXT NOT NULL DEFAULT 'text', direction TEXT NOT NULL DEFAULT 'out', body TEXT NOT NULL, created_by TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX cmsg_cust ON customer_messages(customer_id, at);
