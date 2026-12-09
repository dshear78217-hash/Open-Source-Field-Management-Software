-- Adds a nickname column for the schedule (e.g. "Sam T.").
-- The original shop-specific staff seed and data-repair statements were removed from this
-- unbranded copy. Add your own staff in the app (Settings > Staff) or with scripts/set-password.mjs.

ALTER TABLE users ADD COLUMN nickname TEXT;
