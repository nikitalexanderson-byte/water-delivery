ALTER TABLE customers ADD COLUMN mall_floor integer CHECK (mall_floor BETWEEN -5 AND 150);
CREATE UNIQUE INDEX customers_mall_floor ON customers(team_id,mall_floor) WHERE mall_floor IS NOT NULL;
ALTER TABLE orders ADD COLUMN mall_floor integer CHECK (mall_floor BETWEEN -5 AND 150);

ALTER TABLE driver_order_updates DROP CONSTRAINT driver_order_updates_kind_check,
  ADD CONSTRAINT driver_order_updates_kind_check CHECK (kind IN ('edited','assigned','removed','cancelled','rescheduled'));
