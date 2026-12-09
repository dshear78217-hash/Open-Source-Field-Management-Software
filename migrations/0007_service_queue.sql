-- Service queue cards show the requested window and a duration; several open requests per customer are allowed.
ALTER TABLE jobs ADD COLUMN requested_window TEXT;   -- free text from the call, e.g. "Today 9-11", "After 4 PM"
ALTER TABLE jobs ADD COLUMN duration_min INTEGER;    -- planned length; schedule panel defaults to it
