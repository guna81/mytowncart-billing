-- Optional custom display unit label per item (e.g. "Sqft", "Nos", "Box").
ALTER TABLE items ADD COLUMN unit_label TEXT NOT NULL DEFAULT '';
