-- Review and apply in the IFACET source schema using a DBA-managed view owner.
-- Grant the DashMint SQL reader SELECT on this view only. The owner needs only
-- the underlying fields used here. This definition exposes aggregate results.
CREATE SQL SECURITY DEFINER VIEW dashmint_enrollment_v1 AS
WITH financial_year AS (
    SELECT MAKEDATE(YEAR(CURDATE()) - IF(MONTH(CURDATE()) < 4, 1, 0), 1) + INTERVAL 3 MONTH AS fy_start
),
eligible_enrollments AS (
    SELECT MIN(p.created_at) AS first_enrollment_at
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN frontend_products fp ON fp.id = oi.product_id
    JOIN payments p ON p.order_id = o.id
    WHERE o.billing_email IS NOT NULL
      AND TRIM(o.billing_email) <> ''
      AND oi.product_id NOT IN (267)
      AND (p.refund_status IS NULL OR p.refund_status = 'partial')
    GROUP BY LOWER(TRIM(o.billing_email)), oi.product_id
)
SELECT
    'monthly' AS summary_kind,
    DATE_FORMAT(e.first_enrollment_at, '%b') AS month,
    DATE_FORMAT(e.first_enrollment_at, '%Y-%m') AS month_key,
    COUNT(*) AS enrollment_count
FROM eligible_enrollments e
CROSS JOIN financial_year fy
WHERE e.first_enrollment_at >= fy.fy_start
  AND e.first_enrollment_at < fy.fy_start + INTERVAL 1 YEAR
GROUP BY month_key, month
UNION ALL
SELECT 'total', NULL, NULL, COUNT(*)
FROM eligible_enrollments
WHERE first_enrollment_at >= '2026-04-01 00:00:00'
  AND first_enrollment_at <= '2027-03-31 23:59:59';
