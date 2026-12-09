-- SQL reconciliation. These queries express business rules independently of Dashmint.
USE dashmint_audit_customer;
SET time_zone = '+00:00';
SELECT 'sales_all' AS scenario, SUM(total_amount) AS expected FROM sales_orders;
SELECT 'sales_paid' AS scenario, SUM(total_amount) AS expected FROM sales_orders WHERE status = 'PAID';
SELECT 'sales_nov1' AS scenario, SUM(total_amount) AS expected
FROM sales_orders WHERE ordered_at >= '2026-11-01' AND ordered_at < '2026-11-02';
SELECT 'sales_sku_a' AS scenario, SUM(o.total_amount) AS expected
FROM sales_orders o WHERE EXISTS (
  SELECT 1 FROM sales_order_lines l WHERE l.order_id = o.id AND l.sku = 'SKU-A'
);
SELECT 'sales_known_amounts' AS scenario, COUNT(total_amount) AS expected FROM sales_orders;
SELECT 'sales_duplicate_external_refs' AS scenario, COUNT(*) AS expected
FROM (SELECT external_ref FROM sales_orders WHERE external_ref IS NOT NULL GROUP BY external_ref HAVING COUNT(*) > 1) duplicate_refs;
SELECT 'finance_posted_usd' AS scenario, SUM(amount) AS expected
FROM financial_entries WHERE currency_code = 'USD' AND state = 'POSTED';
SELECT 'financial_large_id' AS scenario, CAST(MAX(id) AS CHAR) AS expected FROM financial_entries;
SELECT 'inventory_nov1' AS scenario, SUM(units_on_hand) AS expected
FROM inventory_snapshots WHERE snapshot_date = '2026-11-01';
SELECT 'inventory_missing_nov1' AS scenario, COUNT(*) AS expected
FROM inventory_snapshots WHERE snapshot_date = '2026-11-01' AND units_on_hand IS NULL;
SELECT 'hr_active_nov' AS scenario, COUNT(DISTINCT staff_code) AS expected
FROM payroll_snapshots WHERE pay_month = '2026-11-01' AND employment_state = 'ACTIVE';
SELECT 'hr_gross_nov' AS scenario, SUM(gross_pay) AS expected
FROM payroll_snapshots WHERE pay_month = '2026-11-01';
SELECT 'marketing_search_conversion' AS scenario,
       CAST(SUM(leads) / NULLIF(SUM(clicks), 0) AS DECIMAL(12,8)) AS expected
FROM campaign_daily WHERE channel = 'Search';
SELECT 'marketing_zero_denominator' AS scenario,
       CAST(SUM(leads) / NULLIF(SUM(clicks), 0) AS DECIMAL(12,8)) AS expected
FROM campaign_daily WHERE channel = 'Referral';
SELECT 'operations_completed_avg' AS scenario, AVG(delivery_minutes) AS expected
FROM shipment_events WHERE delivered_at IS NOT NULL;
SELECT 'operations_eligible_ontime' AS scenario,
       CAST(SUM(on_time) / NULLIF(COUNT(on_time), 0) AS DECIMAL(12,8)) AS expected
FROM shipment_events WHERE delivered_at IS NOT NULL;
