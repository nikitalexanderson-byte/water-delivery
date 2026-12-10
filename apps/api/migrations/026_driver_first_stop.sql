ALTER TABLE trips ADD COLUMN driver_first_order_id int REFERENCES orders(id) ON DELETE SET NULL;
