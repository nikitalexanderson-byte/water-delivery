ALTER TABLE trips ADD COLUMN load_review jsonb, ADD COLUMN approved_load jsonb;
ALTER TABLE orders ADD COLUMN load_deferred boolean NOT NULL DEFAULT false;
