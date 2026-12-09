-- Optional display order of techs on the schedule (Settings → Schedule tech order).
-- Additive only: one new nullable column. NULL = default A-Z name order.
-- The built-in Due Today lane (jobs with a date/time and no tech) is not a user and is not stored here.
ALTER TABLE users ADD COLUMN schedule_order INTEGER;
