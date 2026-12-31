-- Inventory integrates the existing price book, trucks and jobs. Quantities are thousandths of a unit.
CREATE TABLE inventory_sites (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  truck_id INTEGER UNIQUE REFERENCES trucks(id),
  kind TEXT NOT NULL CHECK(kind IN ('warehouse','truck')),
  CHECK ((kind='truck')=(truck_id IS NOT NULL))
);
INSERT INTO inventory_sites(name,kind) VALUES('Main warehouse','warehouse');
INSERT INTO inventory_sites(name,kind,truck_id) SELECT name,'truck',id FROM trucks;
CREATE TRIGGER inventory_site_new_truck AFTER INSERT ON trucks BEGIN
  INSERT INTO inventory_sites(name,kind,truck_id) VALUES(NEW.name,'truck',NEW.id);
END;
CREATE TABLE inventory_items (
  price_book_id INTEGER PRIMARY KEY REFERENCES price_book(id),
  minimum_milli INTEGER NOT NULL DEFAULT 0 CHECK(minimum_milli>=0),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE inventory_balances (
  site_id INTEGER NOT NULL REFERENCES inventory_sites(id),
  price_book_id INTEGER NOT NULL REFERENCES inventory_items(price_book_id),
  quantity_milli INTEGER NOT NULL DEFAULT 0 CHECK(quantity_milli>=0),
  PRIMARY KEY(site_id,price_book_id)
);
CREATE TABLE inventory_movements (
  id INTEGER PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  price_book_id INTEGER NOT NULL REFERENCES inventory_items(price_book_id),
  movement_type TEXT NOT NULL CHECK(movement_type IN ('receive','transfer','consume','adjust_in','adjust_out','return')),
  from_site_id INTEGER REFERENCES inventory_sites(id),
  to_site_id INTEGER REFERENCES inventory_sites(id),
  quantity_milli INTEGER NOT NULL CHECK(quantity_milli>0),
  job_id INTEGER REFERENCES jobs(id),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  unit_cost_cents INTEGER CHECK(unit_cost_cents IS NULL OR unit_cost_cents>=0),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (from_site_id IS NULL OR to_site_id IS NULL OR from_site_id<>to_site_id),
  CHECK (
    (movement_type IN ('receive','adjust_in','return') AND from_site_id IS NULL AND to_site_id IS NOT NULL)
    OR (movement_type IN ('consume','adjust_out') AND from_site_id IS NOT NULL AND to_site_id IS NULL)
    OR (movement_type='transfer' AND from_site_id IS NOT NULL AND to_site_id IS NOT NULL)
  ),
  CHECK (movement_type NOT IN ('consume','return') OR job_id IS NOT NULL)
);
CREATE INDEX inventory_movements_from ON inventory_movements(from_site_id,id);
CREATE INDEX inventory_movements_to ON inventory_movements(to_site_id,id);
CREATE INDEX inventory_movements_job ON inventory_movements(job_id,id);
-- A single INSERT is atomic: reject insufficient stock, then apply both sides.
CREATE TRIGGER inventory_movement_guard BEFORE INSERT ON inventory_movements
WHEN NEW.from_site_id IS NOT NULL
AND coalesce((SELECT quantity_milli FROM inventory_balances WHERE site_id=NEW.from_site_id AND price_book_id=NEW.price_book_id),0)<NEW.quantity_milli
BEGIN SELECT RAISE(ABORT,'insufficient inventory'); END;
CREATE TRIGGER inventory_movement_out AFTER INSERT ON inventory_movements WHEN NEW.from_site_id IS NOT NULL BEGIN
  UPDATE inventory_balances SET quantity_milli=quantity_milli-NEW.quantity_milli WHERE site_id=NEW.from_site_id AND price_book_id=NEW.price_book_id;
END;
CREATE TRIGGER inventory_movement_in AFTER INSERT ON inventory_movements WHEN NEW.to_site_id IS NOT NULL BEGIN
  INSERT INTO inventory_balances(site_id,price_book_id,quantity_milli) VALUES(NEW.to_site_id,NEW.price_book_id,NEW.quantity_milli)
  ON CONFLICT(site_id,price_book_id) DO UPDATE SET quantity_milli=quantity_milli+NEW.quantity_milli;
END;
CREATE TRIGGER inventory_movement_immutable_update BEFORE UPDATE ON inventory_movements BEGIN SELECT RAISE(ABORT,'inventory ledger is immutable'); END;
CREATE TRIGGER inventory_movement_immutable_delete BEFORE DELETE ON inventory_movements BEGIN SELECT RAISE(ABORT,'inventory ledger is immutable'); END;
CREATE TABLE inventory_job_requirements (
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  price_book_id INTEGER NOT NULL REFERENCES inventory_items(price_book_id),
  quantity_milli INTEGER NOT NULL CHECK(quantity_milli>0),
  PRIMARY KEY(job_id,price_book_id)
);
