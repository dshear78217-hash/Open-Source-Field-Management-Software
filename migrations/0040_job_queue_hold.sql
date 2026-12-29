-- v40.23.0: optional queue hold. NULL = automatic, 1 = keep out of the Service Queue, 0 = use normal queue behavior.
ALTER TABLE jobs ADD COLUMN queue_hold INTEGER DEFAULT NULL CHECK (queue_hold IS NULL OR queue_hold IN (0, 1));
