ALTER TABLE orders ADD COLUMN created_by_driver_id int REFERENCES accounts(id) ON DELETE SET NULL;
CREATE INDEX orders_driver_date ON orders(created_by_driver_id,date) WHERE created_by_driver_id IS NOT NULL;
