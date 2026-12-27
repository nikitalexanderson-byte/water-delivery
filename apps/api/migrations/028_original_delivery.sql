ALTER TABLE orders ADD COLUMN original_delivery jsonb;

-- Older early assignments kept the date in the audit log. Recover the window
-- only when bringing the order forward did not replace it.
WITH brought_forward AS (
  SELECT DISTINCT ON (entity_id) entity_id,id,details
  FROM audit WHERE event='order.brought_forward'
  ORDER BY entity_id,id DESC
)
UPDATE orders o SET original_delivery=jsonb_build_object('date',b.details->>'original_date') ||
  CASE WHEN o.early_window_start IS NULL AND NOT EXISTS (
    SELECT 1 FROM audit a WHERE a.entity_id=o.id AND a.id>b.id AND a.event='order.edited'
      AND ((a.details->'changed') ?| ARRAY['window_start','window_end','early_window_start','early_window_end'])
  ) THEN jsonb_build_object('window_start',o.window_start,'window_end',o.window_end)
  ELSE '{}'::jsonb END
FROM brought_forward b
WHERE b.entity_id=o.id AND o.origin='office' AND o.status='assigned'
  AND b.details->>'date'=o.date::text AND b.details->>'original_date'>o.date::text
  AND NOT EXISTS (
    SELECT 1 FROM audit a WHERE a.entity_id=o.id AND a.id>b.id AND
      (a.event IN ('order.rescheduled','order.cancelled') OR (a.event='order.edited' AND (a.details->'changed') ? 'date'))
  );
