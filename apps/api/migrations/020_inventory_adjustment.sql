ALTER TABLE inventory
  DROP CONSTRAINT inventory_kind_check,
  DROP CONSTRAINT inventory_empty_delta_check,
  DROP CONSTRAINT inventory_check,
  ADD CONSTRAINT inventory_movement_check CHECK (
    (kind='load' AND order_id IS NULL AND full_delta>0 AND empty_delta>=0)
    OR (kind='delivery' AND order_id IS NOT NULL AND full_delta<0 AND empty_delta>=0)
    OR (kind='adjustment' AND order_id IS NULL AND sold_shells=0)
  );
