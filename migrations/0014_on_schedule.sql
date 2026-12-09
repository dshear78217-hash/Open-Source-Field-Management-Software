-- Who appears on the Schedule board and in tech pickers.
-- Techs default on; an office admin can be marked "works in the field" without changing their role.
ALTER TABLE users ADD COLUMN on_schedule INTEGER NOT NULL DEFAULT 0;
UPDATE users SET on_schedule = 1 WHERE role = 'tech';
