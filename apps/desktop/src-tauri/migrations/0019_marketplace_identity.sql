ALTER TABLE items ADD COLUMN marketplace_external_id TEXT;

UPDATE items
SET marketplace_external_id = 'itm_' || lower(hex(randomblob(16)))
WHERE remote_product_id IS NULL AND remote_variant_id IS NULL AND content_hash IS NULL;

CREATE UNIQUE INDEX items_marketplace_external_id_unique ON items(marketplace_external_id)
WHERE marketplace_external_id IS NOT NULL;
