-- Period marker remembers the last movement id so uses in the same second after a restock still count.
ALTER TABLE inventory_restock_marks ADD COLUMN last_movement_id INTEGER NOT NULL DEFAULT 0;
