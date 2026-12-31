-- v40.33.0: only the stock room holds counted stock. Truck sites stay in the schema but are unused and hidden.
UPDATE inventory_sites SET name='Stock room' WHERE kind='warehouse' AND name='Main warehouse';
CREATE TABLE IF NOT EXISTS inventory_restock_marks (
  id INTEGER PRIMARY KEY,
  group_key TEXT NOT NULL,
  marked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  actor_id INTEGER
);
CREATE INDEX IF NOT EXISTS inventory_restock_marks_group ON inventory_restock_marks(group_key, marked_at);
