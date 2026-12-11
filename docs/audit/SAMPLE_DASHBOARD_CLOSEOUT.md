# Sample dashboard accuracy closeout

11 December 2026

## Result

The **32 structured widgets on four operational pages** reconciled to independent MySQL queries. The saved sample pages now distinguish payment records, price configuration, and leave requests from broader business measures such as net revenue, enrollment, and approved leave. No source data, source configuration, or grants changed during the closeout.

## Sample dashboard changes

| Page | Change |
| --- | --- |
| IFACET · EMI Payments | The first page presents EMI payment records and recorded GST. Distinct orders count order IDs represented by matching EMI rows. The billing-name chart describes its actual grouping. |
| IFACET · Payments | Labels describe stored final amounts and payment records. The figures include the selected statuses and use the recorded INR currency. Refund adjustments require a separate measure. |
| IFACET · Product Payment Pricing | **Plan Name** replaces **Status**, which was NULL on all 153 rows. Date and Payment Type remain available. The cards distinguish listed option prices and pricing-record creators from payments and active users. |
| PeopleOps HR & Payroll · Leave Requests | Labels describe employees with matching requests and requested days. The status filter determines whether a result includes pending, approved, or other requests. |

The local update revised 27 labels or descriptions and preserved all 34 widget IDs, formulas, and visual configurations. It saved a **before-sample-reconciliation** revision for each dashboard. Dashboard management can restore those page configurations from the revision list. Report assignments were left in place.

## Reconciled examples

Totals are from read-only snapshots on 11 December 2026. Dates below are inclusive at both ends in the dashboard. The independent MySQL predicates used the next day as the exclusive end boundary.

| Page | All time | Example combined filter | Expected filtered result |
| --- | --- | --- | --- |
| EMI Payments | 2,174 payment records, 2,171 distinct order IDs, INR 3,537,685.83 recorded GST | 11 Nov–10 Dec, `ONGOING`, `FLEXIBLE` | 53 payment records and 53 distinct order IDs. Sum and average GST are NULL because the matching rows have no recorded GST. |
| Payments | 27,512 payment records, INR 1,210,275,192.48 stored final amount | 12 Nov–11 Dec, `captured`, `FULL` | 256 payment records, INR 6,011,064.00 stored final amount. |
| Product Payment Pricing | 153 pricing rows, INR 13,574,304.99 sum of listed options | 8 Nov–7 Dec, `EMI`, `3 Installments` | 2 pricing rows, INR 179,000.00 sum of listed options. |
| Leave Requests | 5 requests, 21 requested days | 6 Nov–5 Dec, `Annual Leave`, `PENDING` | 1 leave request, 5 requested days. |

For each widget, the five query scopes were all time, date only, categories only, date and categories, and a combination with a cross-visual filter. All **160 query comparisons** and **32 combined-filter CSV query comparisons** matched. Both the compiled widget SQL and the independent query ran in the same source snapshot. Table comparisons used the dashboard-visible CSV prefix. The billing-name chart's saved selection also matched the direct EMI-to-order join for all **seven peer widgets** and left the origin chart unfiltered by its own selection.

The independent checks used explicit source selects, joins, grouping expressions, and date/status predicates. The IFACET checks used a TLS-verified read replica connection. These source checks cover the named snapshots and saved definitions. The disposable MySQL API suite separately validates endpoint authorization, full CSV contents, and filter enforcement. It passed **17 report workflow checks**, **41 quantitative checks**, and **14 lifecycle checks**. The server build and **11 client tests** passed. [BI-09 regression](../../server/test/report-workflows.test.mjs#L489) · [Quantitative runner](qa/run.mjs)

## Filter behavior

A structured widget execution now returns an explicit error when an active filter cannot be applied. Preview, saved queries, dashboard batches, and CSV follow the same rule. A batch still returns the valid results from its other widgets. Generated SQL inspection identifies unapplied fields for author troubleshooting. The four verified pages each use one date slicer. Multiple independent date slicers remain a roadmap item. [Shared filter resolution](../../server/src/services/biQuery.ts#L780)

## Enrollment boundary and remaining roadmap

The two authored IFACET enrollment charts are on **Enrollment SQL (source approval pending)**. Their IDs, SQL, and output mappings are preserved. The two standalone reports retain their SQL and assignments. The four SQL digests were rechecked. The current server correctly blocks their execution because the replica has no configured approved SQL connection. The chosen IFACET production cutover remains deferred. [Approved view and reconciliation requirements](BI05_SQL_ROLLOUT.md)

This closes the saved sample dashboard reconciliation. Production readiness, net revenue or refund definitions, additional domain scenarios, and remaining platform architecture work use the separate roadmap and acceptance criteria. [Roadmap](BI_ROADMAP.md#phases-and-acceptance-criteria)
