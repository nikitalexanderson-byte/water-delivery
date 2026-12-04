ALTER TABLE orders
  ADD COLUMN early_window_start integer CHECK (early_window_start BETWEEN 0 AND 1439),
  ADD COLUMN early_window_end integer CHECK (early_window_end BETWEEN 0 AND 1439),
  ADD CHECK ((early_window_start IS NULL AND early_window_end IS NULL) OR
    (can_deliver_today AND early_window_start IS NOT NULL AND early_window_end IS NOT NULL AND early_window_end > early_window_start));

ALTER TABLE driver_order_updates ADD COLUMN kind text NOT NULL DEFAULT 'edited'
  CHECK (kind IN ('edited','assigned','removed'));
