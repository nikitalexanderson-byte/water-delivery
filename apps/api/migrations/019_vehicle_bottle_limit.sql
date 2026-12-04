ALTER TABLE vehicles ADD COLUMN load_limit_bottles integer CHECK (load_limit_bottles BETWEEN 1 AND 10000);
