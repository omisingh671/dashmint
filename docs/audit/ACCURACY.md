# Accuracy and regression matrix

Compare the [golden values](qa/expected.json) to independent [SQL oracles](qa/oracle.sql) before querying Dashmint. Then compare each supported consumer for the same metric, grain, source revision, filter context, currency, time zone and role. Exact IDs and decimal amounts compare as strings after agreed scale normalization. A numeric tolerance applies only to an agreed rounded ratio or a chart coordinate.

**Verified** covers the stated example. **Failed** means the observed result differed. **Partial** means part of the path was checked. **Untested** records missing evidence. **Blocked** identifies a capability or environment prerequisite. The [primary run](qa/evidence-2026-12-08.json) and [lifecycle run](qa/lifecycle-evidence-2026-12-08.json) preserve 42 comparisons. Of these, 30 matched expectations and 12 differed. The primary run also reconciled 16 independent reference values. The [browser observations](BROWSER.md) record separate rendering and role checks.

## Executed accuracy checks

| ID | Scenario and expected result | Result |
| --- | --- | --- |
| ING-01 | Valid read-only MySQL account sees 12 base tables. | Verified |
| ING-02 | Wrong password causes Test Connection to reject the attempt. | Verified, HTTP 400 |
| ING-03 | Scan recognizes nullable DATETIME and DECIMAL fields. | Verified |
| ING-04 | Prisma model and field mapping resolve sales_orders.ordered_at. | Failed, SalesOrder.happenedAt |
| ING-05 | Reject invalid schema input and retain the prior model. | Failed, HTTP 200 and zero models |
| CAL-01 | PAID sales is 250.04 in structured report, visual widget and CSV. | Verified |
| CAL-02 | November 1 includes the 23:59:59.999999 row for 190.06. | Failed, 150.03 |
| CAL-03 | Filtering by child SKU includes each eligible order once and totals 250.04. | Verified for one reverse FK |
| CAL-04 | A joined line-item view preserves parent order amount 300.11. | Failed, 400.12 |
| CAL-05 | A SQL-backed KPI calculates 250.04 with the same PAID filter. | Failed, 300.11 |
| CAL-06 | A disconnected campaign filter reports inapplicable context on sales. | Failed, unqualified 300.11 |
| CAL-07 | Count known amounts, including explicit zero, excludes NULL. | Verified, six |
| CAL-08 | Raw data retains the duplicate external ref until a policy is chosen. Total is 300.11. | Verified, duplicate count independently reconciled |
| CAL-09 | Four status buckets return four result rows. | Verified |
| CAL-10 | A single ungrouped summary has one result row and total count one. | Failed, count seven |
| CAL-11 | October and November buckets are 100.01 and 200.10. | Verified for dated buckets |
| CAL-12 | Exact POSTED USD is 9007199254740992.0300. | Failed, 9007199254740992 |
| CAL-13 | The largest ID remains 9007199254740995 after sort and serialization. | Failed, 9007199254740996 |
| CAL-14 | A UTC whole-second instant returns 07:00:00.000Z. | Verified for that instant |
| CAL-15 | As-of November 1 inventory totals 130 known units. | Verified with explicit date filter |
| CAL-16 | November active headcount is two distinct employees. | Verified in the visual query engine |
| CAL-17 | Search conversion is 23/110 rounded to 0.20909091. Referral denominator zero is NULL. | Verified in custom SQL |
| CAL-18 | Completed deliveries average 50 minutes. | Verified |
| CAL-19 | CSV preserves commas, doubled quotation marks and quoted newlines. | Verified |
| LIF-01 | Unfamiliar mixed-domain source can generate a populated dashboard. | Verified, 3 pages and 23 widgets |
| LIF-02 | Chart type and slicer field survive a fresh page-config read. | Verified |
| LIF-03 | Missing-table widget is rejected at save. | Failed, saved and failed later in canvas |
| LIF-04 | Audit activity lists and paginates. | Verified for one page |
| LIF-05 | Report recipient sees one report, zero dashboards, and no export permission. | Verified |
| PER-01 | Raw export streams all 100,000 rows. | Verified |

## Executed source and admin lifecycle checks

| ID | Scenario and expected result | Result |
| --- | --- | --- |
| EXT-01 | A saved report totals two source values, 12.34 + 7.66 = 20.00. | Verified |
| EXT-02 | Updating 12.34 to 17.34 upstream changes the next report query to 25.00. | Verified |
| EXT-03 | Marking the status field hidden removes it from the raw response and preserves the two rows. | Verified |
| EXT-04 | A scan identifies an upstream rename as a conflict and the report handles the incompatible schema. | Failed. Scan returned 200 and report returned 500. |
| EXT-05 | Restore the physical field, scan again and recover 25.00. | Verified |
| EXT-06 | Reject an incompatible replacement source and keep the existing report query working. | Failed. Replacement returned 200 and report returned 500. |
| EXT-07 | A manual relation is listed, a duplicate is rejected and deletion removes the relation. | Verified |
| EXT-08 | Schema-derived report suggestions contain selectable options. | Verified |
| EXT-09 | Rename a page and reorder its widgets, then read back the saved name and layout. | Verified |
| EXT-10 | Delete a synthetic widget and page. Both operations succeed and the page no longer exists. | Verified |
| EXT-11 | A report-only user can read the assigned report. After revocation the same session receives 403. | Verified |
| EXT-12 | Remove the synthetic user, grant, assets and sources. A fresh dashboard detail read receives 404. | Verified |

EXT-04's initial probe uses a retained report response (HTTP 200) as the proposed recovery target. A physical rename can invalidate the live query before Dashmint scans it. Review the contract before enabling this strict gate. A verified last-good result with explicit freshness or a typed unavailable response would both require their own assertions.

## Expanded coverage and regression targets

| ID | Case and acceptance target | Coverage |
| --- | --- | --- |
| DATA-01 | Test empty source, revoked permission, DNS/TLS, wrong schema, Scan timeout/cancel/retry and duplicate reconnect. Each outcome is actionable and creates at most one resumable source draft. | Partial. Wrong password and scan checked. Prior orphan observed. |
| DATA-02 | Inspect physical DECIMAL precision, BOOLEAN, VARCHAR/JSON/BINARY, TIMESTAMP, composite keys and nullable columns. Confirm allowed field types and round trips to browser. | Partial. CAL-12/13 reveal loss. Composite join check exists in report suite. Others untested. |
| DATA-03 | Prisma logical/physical mapping, comments, enums, compound keys, malformed text and invalid types. Incomplete schema imports leave data source and dependencies intact. | Partial, two failures. Additional syntax cases untested. |
| DATA-04 | Raw row import, parsing, normalization, duplicate strategy, invalid-record reporting and repeatable transformations. | Blocked for file ingestion and transformation UI. Duplicate/null/status evidence exists in SQL fixtures. |
| DATA-05 | Add, rename, remove or change a column or FK. Preview dependent widgets/reports, preserve a recoverable version and verify failed refresh rollback. | Partial. Rename broke a saved report. Restore and rescan recovered it. Other changes are untested. |
| REL-01 | Verify many-to-one, left/inner joins and missing keys. Two rows with the same display name remain distinct where identity matters. | Partial. Safe joined report verified. Widget identity/display and missing-child behavior untested. |
| REL-02 | One-to-many and many-to-many never duplicate parent SUM, COUNT or AVG. Composite keys and mismatched join types do not imply uniqueness. | Failed in BI. Structured report guard passes. Multi-hop and many-to-many untested. |
| REL-03 | Resolve manual add/edit/remove, inferred keys, competing paths, composite relation and self joins. Require explicit scope for unsupported paths. | Partial. Manual create/list/duplicate rejection/delete in EXT-07. Other paths remain open. |
| AGG-01 | Reconcile SUM, COUNT, COUNT_DISTINCT, AVG, MIN and MAX including null, zero, negative and repeated amounts. | Partial. First four examples exercised. MIN/MAX and combined edge cases untested. |
| AGG-02 | Grand total and subtotals recompute at the right grain with count, ratios and weighted averages. No average of grouped rates unless explicitly selected. | Partial, SQL ratio verified and CAL-10 failed. Explicit visual subtotals and reusable formulas unimplemented. |
| AGG-03 | Inventory shows expected as-of balance and missing quantity, including sparse dates across warehouses. Historical snapshots do not accumulate as current stock. | Partial, single-date 130 verified. As-of semantic selection still open. |
| AGG-04 | Active headcount deduplicates months. November payroll totals 3,200.00 with one missing amount. Currency views separate USD and INR, POSTED and VOID. | Headcount, precision, fixed and grouped currencies, and missing currency codes are covered. The mixed-currency regression reconciles widgets, structured reports, and CSV to MySQL. Full payroll reconciliation and the business meaning of arbitrary SQL remain open. |
| AGG-05 | Conversion uses grouped numerator and denominator. Zero denominator remains unavailable. Operations on-time rate is two of three eligible rows. Percent is scaled exactly once. | Partial. SQL rates validated against literal oracles. Percentage formatting and report/canvas parity untested. |
| AGG-06 | Empty result, all-null group, real zero and query error are visually and programmatically distinct. | Failed in BR-04. Compare zero order and missing order on every visual style. |
| TIME-01 | Day/week/month/quarter/year grouping at edges, ISO week-year crossover, microseconds and comparison windows. | Partial. Calendar months passed, microsecond boundary failed. Other time grains open. |
| TIME-02 | Compare customer DB/session/display zones, skipped and repeated DST hours, midnight and month-end transitions. | Untested beyond one UTC instant. Finance fixture includes transition instants. |
| FIL-01 | Equals, not equals, contains, less/greater, between, set membership, null/not null, bad types, empty selection and top-N. Reports/widgets/export declare what applied. | Partial. Equals, between and one reverse cross-filter covered. Remaining operator parity open. |
| FIL-02 | Click chart category, verify peers, source exclusion, toggle clear, page switch, browser back/reload and saved filter context. | Partial. BR-02 checked peers and reload. Page/filter lifetime needs design decision and tests. |
| FIL-03 | Search and sort with ties, absent values, case/collation and concurrent source changes. Row counts and bounds remain coherent across visible table and export. | Partial. Basic raw sort/search sampled. Stable tie-break, concurrent updates and combined filters untested. |
| REN-01 | Bar, line, area, donut, KPI and table carry consistent values, units and tooltip labels. Handle zero, negative values and nulls with approved semantics. | Partial. Browser verified bar, donut and KPI. Generated time series rendered. Full visual parity not established. |
| REN-02 | Keyboard sort, focusable table scroll and modal entry/return. Actions remain reachable on 390, 720 and 1440 px with loading/empty/error states. | Partial. Screenshots and a real status selection captured. Keyboard-only traversal, screen reader and browser matrix open. |
| WRK-01 | Connect→preview→create report→share→recipient view→CSV reconciliation. First-time user can perform main actions without documentation. | Partial. HTTP covers setup and reconciliation. Chrome covers saved canvas and recipient. Formal usability sessions untested. |
| WRK-02 | Change visualization/aggregation, reorder/layout, add/delete page, cancel edit, recover failed save, duplicate and undo/reopen. | Partial. Type change persists in Chrome. Add, rename, reorder and delete succeeded over HTTP. Duplication, durable drafts and undo are blocked by missing implementation. |
| WRK-03 | Replace linked source, revalidate persisted fields, filters and permissions. Combine different tables within one source. Cross-source definitions are explicitly unsupported. | Partial. Same-source joins verified for selected paths. Incompatible replacement failed in EXT-06. Cross-source report blocked. |
| ACL-01 | Normal role/no-session, report-only, unrelated dashboard, edit denied, export and revocation tests. Source and dashboard scope remain consistent. | Partial. Positive and denied workflow checks passed, including revocation. Production tenant and session policies open. |
| CSV-01 | Row count, type, ordering, nulls and filter equality. Verify failure/abort audit and resource cleanup, large browser downloads and literal spreadsheet text. | Partial. 50,025-row five-path suite and 100K audit passed. Cancellation, browser memory and spreadsheet behavior open. |
| PER-02 | 1K–1M fixture, warm/cold batches, slow source, concurrency, source churn, sustained load, cache hits, browser performance. | Partial. Local batch/scale, short concurrent burst and a 1M-row Chrome sample measured. Sustained and production-like budgets open. |

## Proposed automated test strategy

| Layer | Initial work | Gate |
| --- | --- | --- |
| Unit | Node test runner for field/relationship validation, decimal serialization, date predicates, null policy, CSV and measure semantics. Keep individual fixture-driven cases readable. | Per PR. Every confirmed defect gets a targeted regression before closure. |
| Integration and API | Real disposable MySQL with these fixtures and existing ecommerce test. Compare normal API contracts, expected errors and SQL results. Treat startup/environment errors separately from numerical mismatches. | Per PR. Keep critical expected values immutable until an approved business-rule change. |
| Browser | Evaluate Playwright against current stack. Use saved fixtures and visible assertions for connection recovery, chart changes, filter parity, role handoff and CSV. Keep screen shots/trace on failures. | Chromium smoke per PR. Expand to backup browser and narrow widths on release candidate. |
| Visual and accessibility | Stable locale, fonts, widths, dates and fixture users. Snapshot onboarding, editor, canvas, raw table, report, error and empty states. Test keyboard focus and disabled controls and run an agreed accessibility checker. | Require human review for changed baselines and track omitted cases. |
| Performance | Start with the reference runner. Add queued/sustained load, DB stage timings, browser traces and resource sampling when the workload is fixed. | Nightly 1M run and before release. Persist distribution, error rate, payload sizes and query plan. |
| Isolation and security | Validate ordinary role allow/deny contracts, response field scope, export, production startup, TLS and approved deployment policy in isolation. | Per PR for contracts. Environment checks in preproduction. |

No tracked CI workflow was found at the baseline. Proposed PR gates are lockfile install, TypeScript, Tailwind, lint, unit, local MySQL integration and browser smoke, followed by scheduled extended browser/visual/load runs. Add or change CI after approval and keep suites, skipped cases and evidence visible in each run.
