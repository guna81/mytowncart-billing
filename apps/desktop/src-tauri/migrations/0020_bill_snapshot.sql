-- Per-bill details a reprint needs (buyer, place of supply, unit, MRP, batch, serial).
ALTER TABLE bills ADD COLUMN snapshot_json TEXT NOT NULL DEFAULT '';
