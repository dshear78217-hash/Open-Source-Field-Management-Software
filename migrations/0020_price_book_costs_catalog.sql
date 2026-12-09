-- 0020: internal cost fields on the price book (staff only, never on invoices), cost snapshot on invoice lines, supplier catalog mappings.
-- ADDITIVE ONLY: no drops, no deletes, no data rewrites.
ALTER TABLE price_book ADD COLUMN cost_category TEXT;     -- internal: "Refrigerant", "Electrical supply house" ...
ALTER TABLE price_book ADD COLUMN vendor TEXT;            -- internal: supplier name
ALTER TABLE price_book ADD COLUMN internal_note TEXT;     -- internal: never shown to customers
ALTER TABLE price_book ADD COLUMN supplier_sku TEXT;      -- the supplier's part number (price_book.sku stays our own item code)
ALTER TABLE price_book ADD COLUMN cost_updated_at TEXT;   -- YYYY-MM-DD (Arizona) of the last cost change
ALTER TABLE price_book ADD COLUMN cost_source TEXT;       -- supplier catalog name that last set the cost, or 'manual'
CREATE INDEX IF NOT EXISTS price_book_supplier_sku ON price_book(supplier_sku);
CREATE INDEX IF NOT EXISTS price_book_vendor ON price_book(vendor);

-- Cost snapshot per invoice line (what the item cost WHEN the line was added), for job cost and margin. Staff only.
ALTER TABLE line_items ADD COLUMN unit_cost REAL;
ALTER TABLE line_items ADD COLUMN cost_category TEXT;

-- Saved column mapping and markup rules per supplier catalog
CREATE TABLE IF NOT EXISTS supplier_mappings (
  id INTEGER PRIMARY KEY,
  supplier TEXT NOT NULL UNIQUE COLLATE NOCASE,
  mapping TEXT NOT NULL,        -- JSON {sku, item_code, name, description, cost, unit, category, vendor}
  rules TEXT,                   -- JSON {global_markup_pct, category_markups, update_sell}
  last_applied_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_by TEXT
);

-- Price book: lock a manual price, last applied markup, merge trail
ALTER TABLE price_book ADD COLUMN price_locked INTEGER NOT NULL DEFAULT 0;   -- 1 = the markup matrix and catalog imports never change the sell price
ALTER TABLE price_book ADD COLUMN markup_pct REAL;                           -- markup % used the last time the matrix priced this item (internal)
ALTER TABLE price_book ADD COLUMN merged_into INTEGER REFERENCES price_book(id);   -- set when a duplicate was merged into another item (the item is kept, inactive)

-- Cost markup matrix: cost bands -> markup %, with optional minimum sell and rounding. One global row plus optional overrides.
CREATE TABLE IF NOT EXISTS markup_matrix (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global','category','supplier','supplier_category')),
  scope_key TEXT NOT NULL DEFAULT '',            -- '' | category | supplier | supplier||category
  label TEXT,
  bands TEXT NOT NULL,                           -- JSON [{from, to, markup_pct | multiplier, min_sell}]
  rounding TEXT NOT NULL DEFAULT 'none',         -- none | up_99 | up_dollar | nearest_dollar | up_5 | up_10
  min_sell REAL,                                 -- matrix-wide floor
  active INTEGER NOT NULL DEFAULT 1,
  is_example INTEGER NOT NULL DEFAULT 0,         -- 1 = sample tiers shipped with the app; the office edits them
  auto_on_cost INTEGER NOT NULL DEFAULT 0,       -- global row only: re-price unlocked items when their cost is edited by hand
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_by TEXT,
  UNIQUE (scope, scope_key)
);
-- EXAMPLE tiers only. Not real pricing policy: edit them in Price book > Markup matrix.
INSERT OR IGNORE INTO markup_matrix (scope, scope_key, label, bands, rounding, min_sell, is_example)
VALUES ('global', '', 'EXAMPLE tiers (edit me)', '[{"from":0,"to":49.99,"markup_pct":100,"min_sell":5},{"from":50,"to":499.99,"markup_pct":50},{"from":500,"to":null,"markup_pct":25}]', 'up_99', NULL, 1);

-- Items a person decided are NOT duplicates (so the review screen stops showing them)
CREATE TABLE IF NOT EXISTS duplicate_dismissals (
  kind TEXT NOT NULL,             -- price_book | customer
  a_id INTEGER NOT NULL,
  b_id INTEGER NOT NULL,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  by TEXT,
  PRIMARY KEY (kind, a_id, b_id)
);
ALTER TABLE price_book ADD COLUMN brand TEXT;                -- Ruud / First Co / Fujitsu / Goodman ... (from the supplier code prefix)
