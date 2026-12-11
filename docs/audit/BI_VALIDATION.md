# DashMint BI accuracy and release validation

**Baseline** · 10 December 2026 · `e11744d` · Synthetic MySQL 8.4.7, Node 22.13.1 and local HTTP. The [audit](BI_ARCHITECTURE.md) and [roadmap](BI_ROADMAP.md) use this execution record plus source inspection. The extension cases below are proposed acceptance tests with specified expected results.

## Current validation record

| Separate check | Result and scope |
| --- | --- |
| Server build | Passed `npm run build --workspace=server`. |
| Client TypeScript and Tailwind | Passed client `tsc --noEmit --incremental false` and `npm run check:tailwind`. |
| Client component and state tests | Passed 10/10 via `tsx --test test/*.test.ts test/*.test.tsx` from `client/`. Covers URL/history filter state, account-scoped preferences, zero/NULL KPI presentation and a decimal string beyond the numeric safe range. [Client tests](../../client/test) |
| Client ESLint | Failed. ESLint found 35 errors and 2 warnings across 66 scanned files. All 35 errors were in the relations editor (19) and admin management page (16). Existing lint findings remain outside this documentation-only audit. [Relations editor](../../client/src/app/super-admin/dashboards/%5Bid%5D/components/RelationsTab.tsx) · [Admin management](../../client/src/app/super-admin/admins/page.tsx) |
| Server automated tests | Passed 13/13 (including subtests) with the newly built server, disposable platform metadata and customer fixtures. Covers production boot guard/demo seed restrictions, mapped import/sensitive defaults, dashboard revision recovery, report-only grants, money, selected grain guards, saved widget authorization, CSV completeness and a narrower-reader credential update. [Server tests](../../server/test) |
| Existing oracle and scale runner | Passed 41/41 checks with `node docs/audit/qa/run.mjs --strict`. Independently verified 16 oracle values before the app checks, including exact values, supported filters/joins, schema import, authorized export and scale scenarios through 1M rows. The first attempt lacked the separate scale tables. Loading `qa/scale.sql` and rerunning on a fresh fixture instance completed the suite. [Runner](qa/run.mjs) · [Fixtures](qa/fixtures.sql) · [Scale](qa/scale.sql) |
| Connection and lifecycle runners | Connection runner passed 7/7 TAP checks including subtests. Lifecycle runner passed 14/14 checks with `--strict`. Tests exercised a timed-out handshake, cancel/retry and concurrent connect, source change compatibility, widget and report lifecycle and share boundaries covered by the suites. [Connections](qa/connections.mjs) · [Lifecycle](qa/lifecycle.mjs) |
| Current environment and limits | Started a fresh loopback MySQL instance with new synthetic platform data and synthetic customer grants. Loaded all five bundled sample schemas and the QA/scale fixtures. The golden and server tests exercise selected sample/QA cases. This run did not independently validate dashboards from every bundled schema. Docker was unavailable to the audit sandbox, so the installed MySQL binary was used. |
| Browser and deployed controls | Current browser UX was inspected in source, supported by current component tests and prior browser evidence. Current end-to-end browser, spreadsheet, deployed TLS/egress and sustained multi-source certification remain open. [Historical browser and performance evidence](#historical-browser-and-performance-evidence) |

### Targeted API observations

| Check | Expected meaning and observed result | Status |
| --- | --- | --- |
| Related line grain | Independent same-line SQL found no order with a child row having SKU A and quantity 3 and returned NULL for SUM. DashMint returned `100.01` because order 101 satisfied the two predicates on separate lines. | Confirms BI-01 for the same-row contract. |
| CTE and scalar shape | A safe CTE grouped the sales fixture by status. SQL Studio's backend preview returned four rows. A SQL KPI using that same grouped output returned a single value of `4`. | Confirms CTE support for this shape and BI-04's arbitrary first-row reduction. |
| Large-money comparison | The widget preserved current-period value `9007199254740992.0200` as a string. Its comparison contained NULL previous, current and delta values. | Confirms that the comparison metadata drops an exact current amount through the number-only branch in BI-07. This observation alone does not establish the appropriate prior baseline. |

## Phase 1 related child filter impact

On 10 December 2026, a read-only metadata inventory of the configured local platform found **6 dashboards, 14 pages and 112 saved widgets**. All widget definitions were readable. The inventory checked the page's active-capable date and dropdown definitions, eligible chart-origin fields, visible catalog fields, source relationships and saved widget joins. It also considered parents reachable via a forward join added by another filter. It found **0 widgets with a candidate for the reverse-child filter path** under their current dashboard controls. This is an inventory of local saved definitions. Customer fact rows, historical filter selections, author previews and other deployments were outside this check.

| Existing dashboard pattern | Impact if matching is changed globally |
| --- | --- |
| No relevant child filter, or one filter resolved through a particular reverse edge | Results stay the same for that edge. One child predicate still needs one matching record. |
| Filters against the widget's base table, its explicit joins or a permitted outgoing join path | The current planner applies direct row predicates. Grouping reverse predicates would leave these paths unchanged. A line detail table already applies Product and Quantity to the same line. |
| Two dropdowns, or a dropdown plus a compatible chart click, resolve to the same reverse edge for a parent widget | Current behavior permits different child rows to satisfy the conditions. Requiring one common row can remove previously selected parent orders, changing KPI, grouped totals, details at the parent grain, period comparisons and CSV. Non-negative additive totals and counts can fall. Signed totals and ratios depend on which rows drop out. |
| Filters point to different child relationships, or “contains both products” intentionally uses separate child rows | Each relationship or independently scoped predicate needs its own match. A global grouping rule could invalidate legitimate reports. The proposal preserves these scopes. |
| Standalone structured and custom SQL reports, and custom SQL widgets | These use separate filter paths. This specific planner change would affect only structured widget reverse-child filters. SQL widgets continue to enforce their own applicability rules. |

### MySQL regression cases

The test saves two parent KPIs, a child detail table and a product chart against the bundled e-commerce fixture. It compares both parent modes with independent MySQL oracles and exact fixture totals. It exercises preview, saved dashboard batch, preview CSV and saved CSV for both two dropdowns and a dropdown plus chart selection. Additional checks cover an independent filter on another field, inactive groups and invalid or overlapping bindings. The server build and 14/14 server tests passed on a fresh MySQL 8.4.7 instance. [Regression test](../../server/test/report-workflows.test.mjs#L333) · [E-commerce fixture](../../sample-databases/01_sample_ecommerce_db.sql#L129)

The browser fixture showed 667 and 393 for the two saved modes under the same filter selections. Enabling a same-line group on the existing 667 widget changed its preview and saved value to 393. Reopening the editor showed both selected fields. The browser test included keyboard selection of the Quantity checkbox.

| Active child predicates | Same-line matching | Separate-line matching, current parent KPI and CSV |
| --- | --- | --- |
| Product 4 and quantity 1 | Order 13, total `393.00` | Orders 9 and 13, total `667.00`. Order 9 has product 4 at quantity 2 and another line at quantity 1. |
| Product 3 and quantity 2 | No orders, SUM is NULL | Order 9, total `274.00`. Its product 3 line has quantity 1. |

### Implemented calculation rule

In the structured widget editor, use **Same-line filters → Add same-line group**, choose a saved relationship from the child to the widget's base or explicitly joined table, then check two or more fields. Active page slicers and chart selections on those fields must match one child row. Each group is evaluated independently. Ungrouped fields and existing widgets without a group keep independent matching. A field can belong to one group. Preview uses the active dashboard filter context when available. The binding is stored in the widget configuration and shared by preview, saved queries and CSV. Missing relationship or field metadata returns a configuration error so the widget cannot silently revert to independent matching.

## Phase 1 multi-hop report impact

On 10 December 2026 a read-only inventory of the configured local platform found **two saved reports, both authored SQL**. There were **zero saved structured reports or ambiguous structured joins** in that database. The check used report definitions and visible catalog/relationship metadata. It did not read customer records or examine other deployments. SQL reports use a separate compiler and keep the joins written by their authors. [Report execution branch](../../server/src/routes/reports.ts#L492)

Before BI-02, the visual builder included fields from the base and previously joined tables, but its selector stored only the column name. `prepareReportRecords` anchored each left operand to the base table even when a saved definition contained `fromTable`. The grain validator could interpret that qualifier and validate a different relationship from the one query and CSV executed. [Builder source selector](../../client/src/app/super-admin/dashboards/%5Bid%5D/components/ReportBuilderForm.tsx) · [Report compiler](../../server/src/services/query.ts#L321) · [Grain check](../../server/src/services/reportGrain.ts#L43)

| Definition pattern | Before change | Implemented treatment |
| --- | --- | --- |
| Each join starts from the base table | Existing report and CSV share the intended join plan. | The same row membership, order and aggregate inputs are preserved. |
| Unqualified source field appears on the base and an earlier joined table | The compiler uses the base table. The earlier table may have been the author's original selection. | The base binding stays in effect. The builder, preview and report viewer flag it for review. CSV returns a warning count in `X-DashMint-Join-Warnings` and preserves its data format. |
| Unqualified source field exists only on an earlier joined table | The compiler fails to resolve it on the base. A persisted invalid definition returns 409 for both query and CSV. | The report and CSV return `REPORT_JOIN_REVIEW_REQUIRED`. The author can select the qualified field in the builder. |
| Saved `fromTable` names an earlier joined table | The qualifier is stored, but SQL still uses the base. Correctly consuming the qualifier may change values for affected definitions. | An explicit source must be the base or an earlier joined table. The validated path drives grain checks, records, count, CSV and newly pinned widgets. Existing explicit non-base definitions in another deployment need a rollout review. |

### MySQL regression cases

The bundled e-commerce fixture has lines 3 and 4 on order 3. The qualified report follows `order_items.order_id` → `orders.id` → `payments.order_id` and reconciles to **223.00** on both lines in MySQL, the saved report and CSV. The ambiguous unqualified report preserves the legacy **423.00** for line 4 with an explicit warning. The suite also checks a valid two-join base-table report, authored SQL, paginated counts, rejection of a forward reference and explicit repair of a join that needs `orders.customer_id`. [Regression test](../../server/test/report-workflows.test.mjs#L210) · [Fixture data](../../sample-databases/01_sample_ecommerce_db.sql#L129)

The server build and all 15 server checks passed against disposable MySQL 8.4.7. Client TypeScript, targeted ESLint, Tailwind and all 10 client tests passed. In the disposable browser fixture, the legacy report showed its warning and the 423.00 value. Selecting `orders.id` and saving corrected both report rows to 223.00. The newly pinned table displayed the same two payments.

## Phase 1 saved report filter impact

The configured local platform had **two saved reports, both authored SQL**, in the 10 December 2026 read-only inventory. There were **zero structured reports, zero unsupported structured filter operators, and zero malformed structured filter definitions**. Both SQL reports had empty report-level filter metadata. The scan inspected saved definitions only. It did not read customer records or reach other deployments.

The visual report builder offers four operators, `equals`, `contains`, `greaterThan` and `lessThan`. Before BI-03, the compiler's default branch emitted no predicate for an unsupported operator. Query and CSV both used that compiler and could agree while returning too many rows. Authored SQL defines its own filters. Widgets use a separate vocabulary. [Builder options](../../client/src/app/super-admin/dashboards/%5Bid%5D/components/ReportBuilderForm.tsx#L9) · [Report filter validation](../../server/src/services/query.ts#L286)

| Pattern | Before BI-03 | Implemented behavior |
| --- | --- | --- |
| Saved filters use the four supported operators and valid operands | The report emits the predicates for count, query and CSV. | The same four comparisons accept text, finite numbers and boolean values. Comparison direction and the existing LIKE semantics are preserved. |
| A valid filter is combined with an unsupported operator on a valid field | Only the supported predicate is emitted. Rows may appear outside the author's intended result. | Create/update rejects invalid filters with 422. Query and CSV on existing invalid definitions return 409 with `REPORT_FILTER_REVIEW_REQUIRED` until the definition is repaired. |
| A structured report intentionally has no saved filters | The report runs without saved report predicates. | An empty filter list remains valid. |
| Authored SQL report | Query and CSV run the authored SQL. | The authored SQL continues to define filtering. |

### MySQL regression

The bundled e-commerce fixture uses `status equals SHIPPED` plus `id in [11]`. The independent MySQL oracle for both conditions returns **order 11 (307.00)**. Before the fix, both report query and CSV included order 15 as well, and the two rows added up to **637.00**. The regression now requires rejection on new save and update, blocks both query and CSV for a pre-existing invalid report, and verifies that the assigned reader gets only order 11 after the author repairs the definition. The four supported operators reconcile with independent SQL and CSV, and the authored-SQL path keeps its own scope. [Regression test](../../server/test/report-workflows.test.mjs#L332) · [E-commerce fixture](../../sample-databases/01_sample_ecommerce_db.sql#L107)

The builder shows a required operator choice for an unsupported saved value and prompts the author to replace or remove the affected filter. An unreadable filter definition opens as a draft row that requires the same review. A valid saved filter column stays selected even when it is absent from the displayed report columns.

All 16 server checks and 10 client tests passed. The browser check used the disposable MySQL fixture. The author kept the saved Status filter, replaced the invalid operator with Equals, saved the report and saw only order 11 (307.00). The MySQL regression independently checked the restored CSV content.

## Phase 1 SQL KPI result validation

The 10 December 2026 read-only inventory of the configured local platform found **2 dashboards, 4 pages, 34 widgets, 2 authored SQL reports and 0 saved revisions**. All 16 KPI cards were structured widgets. The two SQL widgets, **Monthly Enrollment Trend** and **Monthly Enrollment Trend - FY 2026-27**, were bar charts on **IFACET Production (Read Replica) Dashboard**. **PeopleOps HR & Payroll** had only structured widgets. Both standalone reports, **Monthly Enrollment Trend** and **Total Unique Enrollments**, use the SQL report path. The inventory read saved definitions only.

SQL KPIs now require an explicit result alias at save and execution. The shared check reads at most two rows from the authored result before widget paging or search. CSV uses the validated rows directly. Empty results show **No data** and produce only the CSV header. One NULL row shows **Unavailable** and exports a blank cell, while a numeric zero displays and exports `0`. Saved SQL KPI definitions with a missing or stale alias or multiple rows require author repair. [KPI query path](../../server/src/services/biQuery.ts#L324)

The disposable MySQL fixture returned **18** payments and three independent status counts, **PENDING 1, REFUNDED 1, SUCCESS 16**. The regression compared author preview, saved query, dashboard batch, preview CSV and saved CSV with exact values. It rejected grouped KPI saves and exports, verified repair and permission checks, and kept the three grouped rows available in SQL charts, tables and reports. An authored top-one query returned **16**. All 17 server checks and 10 client tests passed. [Workflow regression](../../server/test/report-workflows.test.mjs#L570)

In the browser, pinning required a value alias. A grouped report with no stored column list accepted manual alias entry and showed the multi-row error. Selecting **Payment count** for a scalar report pinned a KPI showing **18**. The dashboard also rendered **No data**, **Unavailable**, and `0` for the three corresponding fixture queries.

## Phase 1 restricted SQL and enrollment reconciliation

The four IFACET definitions reference the hidden `orders.billing_email` field for deduplication. Their output columns contain aggregate results. The local metadata inventory found zero ordinary-user grants for the two reports or their dashboard. The total report uses fixed FY 2026–27 timestamps. The monthly report and both widgets have identical SQL and use a rolling April-to-March window.

The disposable MySQL test compared every fixture definition with the approved view before updating the four definitions. A repeated learner/product counted once, a different product counted again, a partial refund remained eligible, and the excluded product, full refund and missing key contributed no enrollment. Expected results were **April 1, May 2, total 3**. Reads and exports preserved existing assignments. A raw hidden-field dependency, broader MySQL privileges, and a hidden view were rejected. **18 server checks, 41 quantitative probes, and 14 lifecycle probes passed.** [MySQL regression](../../server/test/report-workflows.test.mjs#L709)

The live preflight matched the four audited definitions and stopped before source queries because the configured IFACET source had no approved SQL profile. The live comparison and cutover are pending. [Read-only preflight and rollout](BI05_SQL_ROLLOUT.md)

## Phase 1 ambiguous filter path impact

A read-only inventory inspected **2 dashboards, 4 pages, 34 widgets and 2 standalone SQL reports**. It traced saved dropdowns, date filters and eligible chart selections through visible relationship keys, each widget's declared joins and same-line bindings, and tables brought in by earlier runtime filters. Before BI-06, the planner took the first shortest outgoing path, up to three hops, or the first compatible reverse relationship when no outgoing path existed. The grain check can reject multiplying joins. The relationship binding establishes which business role to use. [Runtime resolver](../../server/src/services/filterPaths.ts#L29) · [Grain check](../../server/src/services/reportGrain.ts#L31)

| Dashboard and page | Pre-change impact |
| --- | --- |
| **IFACET Production (Read Replica) Dashboard → Learning & Enrollment Overview** | Selecting a category on **Top Orders by Total Gst Amount** sends `orders.billing_name`. Six EMI-based widgets can receive it via `emi_payments.order_id → orders.id` or `emi_payments.payment_id → payments.id`, then `payments.order_id → orders.id`. Before BI-06, the shorter, direct path won. The six widgets are **Active Orders**, **Avg Total Gst Amount**, **Total Emi Payments**, **Total Gst Amount**, **Total Gst Amount by Current Status**, and **Total Gst Amount Over Time**. |
| **IFACET Production (Read Replica) Dashboard → Payments and Product Payment Pricing** | No ambiguous path candidates under the saved controls. |
| **PeopleOps HR & Payroll → Leave Requests** | No ambiguous path candidates under the saved controls. |

The IFACET replica comparison used verified TLS and a read-only, aggregate-only query capped at 10,001 rows. The cap was not reached. All **2,174** EMI payment rows produced the same joined order and billing label through both paths, including the same missing-order status. Both target IDs are physical primary keys. The replica exposes the `payments.order_id` foreign key and no foreign-key constraints on the two EMI links. The equality is a data observation at this snapshot, so an explicit choice still matters if the paths diverge. The two SQL charts and two standalone SQL reports use separate paths.

### Implemented behavior and MySQL regression

The six IFACET widgets were updated in one local platform metadata transaction. A separate read-only check found all six bound to `emi_payments.order_id → orders.id` for `orders.billing_name`. The update touched only their widget query definitions and timestamps. The BI-05 cutover remains deferred.

Use the editor's **Query definition** to save `filterPathBindings`. A binding identifies the filtered `table` and `field`, the `direction` (`forward` or `reverse`), and the ordered `relations` with their source and target columns. Forward paths can contain up to three relationships. Reverse paths use one correlated relationship and preserve the target widget's measure grain. Direct and explicitly joined fields and BI-01 same-line groups retain their existing behavior. A stale binding or unresolved active ambiguity produces a widget error and prevents a CSV attachment. Partial physical composite foreign keys are rejected.

| Disposable MySQL case | Independent expected result |
| --- | --- |
| Direct order versus linked payment's order | Three synthetic EMI amounts of `100.00`, `40.00` and `25.00` point directly to orders `101`, `202`, `101` and indirectly to `202`, `101`, `101`. Selecting order `101` returns `125.00` directly or `65.00` via the payment. Unbound ambiguity is rejected. Preview, saved query, dashboard batch and CSV agree with each explicit binding. |
| Two outgoing roles of equal length and filter order | Ship-to and bill-to select different order IDs. Reversing relation insertion order or applying another dropdown first leaves an explicit binding's IDs and totals consistent. |
| Two reverse edges and several matching children | Two children from parent `101` to parents `102` and `103` select parent `101` once through the source role, or parents `102` and `103` through the destination role. Assert `EXISTS` preserves parent grain and BI-01's two matching modes retain their results. |
| Compatibility and failure | Compare unambiguous, base-table and explicitly joined controls against their existing results. Check inactive filters, stale bindings, and a composite key with repeated IDs across tenants. Require all key parts if supported, or an explicit unsupported status. Unresolved widgets emit no CSV attachment. Dashboard read and export permissions still apply. |

The disposable MySQL run passed **19 server checks, 41 quantitative probes, and 14 lifecycle probes**. It also tested both orders of activating a filter that introduces a second relationship. Client TypeScript, targeted ESLint, Tailwind and all 10 client tests passed. [BI-06 regression](../../server/test/report-workflows.test.mjs#L996)

## Phase 1 exact decimal KPI comparisons

The read-only inventory found **16 KPIs across 4 pages and 2 dashboards**. Six IFACET amount KPIs on **Learning & Enrollment Overview**, **Payments**, and **Product Payment Pricing**, and **Avg Days Count** on **PeopleOps HR & Payroll → Leave Requests** exercise exact-value aggregates. All four saved pages default to **All Time**. A bounded sample of two adjacent weekly windows per page found no precision-string failures. The sampled Product Payment Pricing window had a missing prior amount.

BI-07 calculates the percentage from the original MySQL scalars at a common integer scale and rounds once to one decimal place, with ties away from zero. Absolute prior value remains the denominator. The comparison response preserves exact decimal strings when conversion would lose digits, including rounded percentages outside the safe numeric range. A missing amount or a zero denominator yields a NULL delta. A small valid change that rounds to zero yields `0`. The preceding calendar window still contains the same number of days as the selected window. CSV exports the current aggregate with the same precision as the KPI. [Decimal calculation](../../server/src/services/decimalComparison.ts#L16)

The MySQL regression reconciles the prior and current amounts and the percentage in preview, saved widget queries and dashboard batches. It validates CSV against the same current amount. Cases cover a large exact increase of **25%**, a one-cent change beyond the safe integer range, positive and negative **0.05%** ties, a value just below the rounding tie, NULL and zero inputs, a negative baseline, and an exact large percentage. The fixture checks a leap-day close and applies the same currency, state and channel selection to both periods. [Workflow regression](../../server/test/report-workflows.test.mjs#L1131)

All **20 server checks, 41 quantitative probes, 14 lifecycle probes, and 11 client tests** passed. In a browser connected to disposable MySQL with the selected March 1–2 date range, the saved cards displayed **+25%**, **+0.1%**, and **+9999999999999999900%**. The missing-baseline card displayed without a comparison badge.

## Phase 1 table sort and CSV order

The read-only pre-change inventory found four table widgets among 34 saved widgets on two dashboards. Each widget had a saved descending date order and a 20-row limit. The table below records the default unfiltered source comparisons.

| Dashboard and table | Pre-change result |
| --- | --- |
| IFACET · Recent Emi Payments | All 20 highest Total Payable rows were outside the displayed rows. Text comparison misordered each of the four displayed decimal fields. |
| IFACET · Recent Payments | The highest-sorting Status was outside the displayed rows. |
| IFACET · Recent Product Payment Pricing | 19 of the highest 20 Amount rows were outside the displayed rows, including the maximum. Text comparison also misordered the displayed amounts. |
| PeopleOps HR & Payroll · Recent Leave Requests | All five rows fit. The Days Count header changed the displayed order while CSV retained Request Date order. |

BI-08 sends the selected output and direction through the widget query and CSV routes. MySQL orders the filtered set using the native type before applying the display limit. An interactive sort puts NULLs last in both directions. Structured tables use visible primary keys or group expressions to break ties, with projected values as a fallback for sources without a usable key. Authored SQL tables order the returned aliases and keep any inner `LIMIT`. The CSV button indicates that the export includes all matching rows within the query's scope. Sort selections are temporary and can be reset to the saved default. [Table widget](../../client/src/components/bi/TableWidget.tsx#L46) · [Structured planning](../../server/src/services/biQuery.ts#L822) · [SQL result order](../../server/src/services/customSql.ts#L135)

The disposable MySQL workflow compares author preview, preview batch, saved widget query, saved dashboard batch and both CSV endpoints against independent SQL and explicit expected row IDs. It covers a default date tie, both decimal directions, a one-cent difference beyond JavaScript's safe integer range, negative and zero values, NULLs, ties across a page boundary, numeric-looking text, dates, grouped totals, an authored SQL limit, invalid sort fields and read versus export permissions. [BI-08 workflow regression](../../server/test/report-workflows.test.mjs#L1235)

The report workflow passed all **16 checks** on disposable MySQL 8.4.7. The **41 quantitative probes**, **14 lifecycle probes**, and **11 client tests** also passed. In the saved dashboard browser fixture, the filtered default showed IDs `8, 9, 7`. Enter on the Amount header returned `5, 4, 1` descending and `6, 9, 3` ascending. Focus stayed on the header. Changing the filter immediately after sorting returned only the new filter's rows. The browser CSV button completed an export of all nine filtered records, as recorded in the disposable audit log. Reset sort restored the saved date order.

## Reviewed measures and query controls

The earlier disposable MySQL report workflow passed **18 checks**. It compared a versioned distinct count, a ratio of sums, and a fixed-day amount to independent queries. The linked report and widget resolved the same reviewed distinct-count revision and produced identical CSV. The workflow also covered incompatible filters, declared SQL output filters, detail permissions, and full CSV delivery. [MySQL workflow](../../server/test/report-workflows.test.mjs#L502)

### Phase 2 rolling inventory and typed SQL

The report workflow passed **20 checks** on disposable MySQL 8.4.7. The inventory fixture reconciled **130.00** carry-forward and **90.00** same-day across widget preview, saved dashboard batch, report query and CSV. The previous-day report returned **140.00**. A timestamp tie selected the highest key, a midnight reading belonged to the next day, and a chosen NULL remained NULL. A post-selection state filter left only the west warehouse’s **40.00**. Both saved CSV endpoints reported the effective as-of date and policy. [Inventory regression](../../server/test/report-workflows.test.mjs#L553)

The CTE regression returned **16** successful payments with its stored default and **1** pending payment with the dashboard filter. It kept the decimal **9007199254740992.01** through a repeated slot, standalone preview, saved execution and streaming CSV. A quoted slot-like literal survived unchanged. Invalid decimals and incompatible multi-selects were rejected. [Typed SQL regression](../../server/test/report-workflows.test.mjs#L610)

A focused browser check on the disposable API and database opened two published measure versions, returned a profile of all 18 fixture orders within the sample budget, and created a report linked to the selected revision. The server build, client TypeScript, Tailwind conventions, and focused lint checks passed. The repository has a CI workflow definition. Hosted CI and production load, restore, and supported spreadsheet checks remain release evidence.

## Historical browser and performance evidence

The prior audit on 8–9 December 2026 exercised saved canvas filters, report-only sharing, connection correction/reuse and raw-table keyboard sorting in Chrome. It reconciled the PAID KPI to `250.04`, distinguished a real zero from an unavailable NULL group after the fix and verified Back/Forward/reload of filtered pages. It also checked dashboard/raw-table layouts at 390, 720 and 1440 px. These targeted checks leave formal accessibility, spreadsheet and current browser certification open. [Historical handoff and closeout](TRACKER.md#session-handoff)

The 8 December benchmark used Node 22.13.1, MySQL 8.4.7, Windows (22 logical processors, 31.5 GiB RAM), API and customer DB on loopback and a Next.js development build. Four widgets ran SUM, distinct customers, region SUM and month SUM against nested fixture prefixes. The selective query used PAID and two days. Each case had six HTTP samples. Report the median and range. [Scale fixture](qa/scale.sql) · [Oracle runner](qa/run.mjs)

| Source rows | Four-widget median (range) | Selective median (range) |
| ---: | ---: | ---: |
| 1,000 | 24 ms (17–42 ms) | 22 ms (20–28 ms) |
| 10,000 | 24 ms (19–30 ms) | 29 ms (24–32 ms) |
| 100,000 | 132 ms (101–140 ms) | 36 ms (28–42 ms) |
| 1,000,000 | 841 ms (766–946 ms) | 25 ms (22–37 ms) |

Six concurrent 1M-row batches took 893–1,738 ms. The 100K-row CSV returned 6,182,322 bytes in 637 ms. In one 1M-row Chrome capture at 720 × 869 px, LCP was 1.47 s, CLS 0.04 and INP 320 ms. A broad PAID filter took 2.86 s and matched 800K rows. These short, local development runs leave sustained throughput, deployed rendering, peak browser memory, cache effectiveness and multi-source contention open. Use the benchmark as the baseline for Stage 4 measurements.

## Fixture inventory and reuse

- [Bundled sample databases](../../sample-databases) provide e-commerce, SaaS CRM, healthcare, logistics and HR/payroll schemas for discovery, classification, generator and lifecycle smoke. E-commerce covers order/line/payment shape. CRM covers accounts/deals/reps. Healthcare and payroll cover synthetic sensitivity. Logistics covers operational history. There is no curated education or rental-night fixture.
- [Audit fixture data](qa/fixtures.sql), [independent SQL oracles](qa/oracle.sql) and [expected values](qa/expected.json) cover sales, finance, inventory, HR, campaign ratios and operations. Current examples include all sales `300.11`, paid sales `250.04`, November 1 sales `190.06`, November 1 stock `130`, an ID `9007199254740995`, financial total `9007199254740992.0300` and a weighted conversion of `0.20909091`. Keep business expectations independent of DashMint's compiler.
- Reuse [sample/fixture setup](qa/README.md), server Node tests, client TSX tests and the scale runner. Add explicit fixture setup/cleanup and a unified script later. Keep account credentials and test writes confined to a fresh loopback instance and disposable schema. Add separate maintainers for fixture contracts, data policy and the production release matrix.

## Proposed golden domain cases

All additions use fixed keys, ordered inputs, exact decimals, an explicit fiscal rule and documented fixture policies. Values below are test definitions. Product owners still approve real business rules.

| Case | Fixture and independent expectation | Cross-surface proof |
| --- | --- | --- |
| **EDU-01 · Enrollment vs unique learners** | Learner L1 has two eligible enrollments across courses A and B. Learner L2 has one eligible enrollment in A. L3 has one withdrawn enrollment. Completion events contain two attempts for L1/A and one completion for L2/A. Under the fixture policy, total eligible enrollments = 3, distinct eligible learners = 2, completed eligible enrollments = 2, completion rate = 2/3. If date switches from enrollment to completion, use the expected event population for that role. | KPI distinct total reconciles from contributing IDs and is recomputed separately from course distinct counts (A=2, B=1). Drill Course A to two enrollments and keep both attempts out of the denominator. Redact or deny learner detail independently from summary. |
| **COM-01 · Order and line grain** | Reuse orders 101–107. Paid orders are four and paid amount = `250.04`. November 1 amount = `190.06`. SKU A plus quantity 3 on the same line has zero matching orders. Separate existential constraints match order 101. Extend with order P in segments S1/S2 and order Q in S2, both amounts `40.00`. Distinct orders = 2 and total = `80.00`. Membership totals by segment can be S1=`40.00`, S2=`80.00` when explicitly labelled overlapping. | Validate conditional sums, distinct totals, top-N versus full export, many-to-many warnings, equality of independent SQL and shared plan. Block raw joined SUM at order grain. Show allocation separately if a policy exists, for example 50/50 for P yields S1=`20.00`, S2=`60.00`. |
| **FIN-01 · Capture/refund/FX** | USD captures P1=`100.00`, P2=`50.00`, P3=`50.00`. Posted refunds on P1 are `30.00` and `10.00`, P2 is refunded `50.00`, one pending `20.00` refund is excluded. Gross=`200.00`, posted refunds=`90.00`, net=`110.00`, refund amount rate=45%, fully refunded captures=1, partially refunded=1. EUR `80.00` remains separate. With an approved rate of 1.25 USD/EUR, EUR contribution is `100.00` USD at its declared rate date. Missing currency/rate fails by fixture policy. | Pre-aggregate capture and refund facts separately. Check date roles, reconciliation rows, export exact amounts, multi-currency policy, scale/rounding and adjacent large IDs. Include transactions in different periods to demonstrate gross-by-capture vs refund-by-refund-date. |
| **INV-01 · Inventory as of** | Use QA's `130` at November 1 with one missing amount as current baseline. Proposed separate fixture has W1=100, W2=40 on day 1, W1=90 on day 2 and W2 missing on day 2. Latest-per-warehouse with approved carry-forward yields 130 and a warning for W2. Strict same-day yields one known value 90 with incomplete scope. A naive temporal sum gives 230. | Require metric metadata to name its snapshot policy. Chart each point by its as-of date. Warehouse filter isolates W1=90. Period totals preserve semi-additivity and show why strict and carry-forward differ. |
| **SAL-01 · Sales and segmentation** | Extend CRM with four closed deals, three won and one lost, plus one open deal. Fixture win rate = 75% of closed deals. Same-named customers C1/C2 and accounts that buy in two months test identity vs display label. Monthly distinct buyers Jan=2 (C1/C2), Feb=2 (C1/C3), quarterly total=3. A campaign has 3/10 and 20/100 conversions, so weighted conversion=23/110≈0.20909091. An empty denominator returns NULL. | Validate closed/won date filters, chart point to rep/segment, stable customer drill and exact CSV. Use effective-dated segment assignment for historical view and reject overlapping assignment intervals. |
| **BOOK-01 · Occupancy** | UTC stay window `[2026-06-02, 2026-06-05)`. Two units have six candidate nights, with unit B unavailable one night, so capacity=5. Confirmed booking on A spans `[06-01,06-04)` yielding 2 nights in range. Confirmed booking on B spans `[06-04,06-05)` yielding 1. Exclude cancelled rows and checkout day. Occupied=3, occupancy=60%. Across a zero-capacity period occupancy is NULL. | Date slicers for booking and stay are separate. Chart daily at unit-night grain. Property filter and authorized booking detail reconcile to occupancy inputs. Wrong-grain joins and overlapping confirmed bookings raise explicit validation. |

## Release test matrix

| Gate | Required checks and failure evidence | Run cadence |
| --- | --- | --- |
| Catalog and profiling | Exercise mapped Prisma types, composite key groups, declared/inferred FK provenance, optional/missing/orphan targets, duplicates and changing nullability/types. Synthetic quality values include NULL, empty text, 0, unknown currency, invalid/zero date (where SQL mode permits), malformed text dates and repeated external IDs. Verify sampling limits, distinct methods, permissions, warning counts and drift status. Ensure profiling terminates on a slow/unindexed source with a bounded outcome. | Fast units and local MySQL per change, bounded 1M profile before release. |
| Planning and reconciliation | Same-row vs independent child matches, multi-hop role selection, missing or multiple eligible paths, 1:N/M:N, optional LEFT join and compound keys. Recompute distinct and ratio totals at requested grain, preserve lossless numbers, verify snapshot and FX. Compare independent SQL/golden values, row IDs and plan dispositions, including deliberately rejected queries. | Planner unit snapshots and real MySQL end-to-end on CI. |
| Dates and historical context | Half-open boundaries at microseconds, month/year end, leap day, invalid range, named date roles, duplicate times across DST fallback and missing spring-forward times. Example fixture fiscal year starts April 1, so `2026-03-31` is in FY2025 and `2026-04-01` is in FY2026 when fiscal label uses start year. A business day in Asia/Kolkata begins at 18:30 UTC the previous date. Verify stated timezone, Q/MTD/YTD and prior period definitions independently. | Unit plus real MySQL with sessions in multiple configured zones. |
| Filters and complex SQL | Test default replacement vs independent intersection, empty selection vs NULL, multi-select, include/exempt/inapplicable states, source visual exclusion, bucket clicks, role-specific date ranges and disconnected filters. Test typed parameter slots inside CTE/subquery and outer alias, explicit required/missing/range errors, pre-row vs HAVING vs result placement, scalar 0/1/many rows, and deterministic paging. Match preview/dashboard/report/CSV per declared scope. | API integration and browser smoke. |
| Trust and UX | Assert visible zero, NULL, no data, stale, incompatible, permission denied, invalid/unsafe measure, timeout and failed query as distinguishable states. Data freshness label reflects actual provenance, not response time. Confirm SQL inspection, filter dispositions, metric-definition revision and author review evidence. Use keyboard-only, keyboard chart selection, focus recovery and widths 390/720/1440. Bring selected page into view and check connect/retry → publish → export. | Component assertions and real browser in CI. |
| Access and isolation | Check allowed and denied operations for anonymous, author, dashboard viewer, report-only viewer, viewer without detail and export roles across two intentional security scopes. Cover metadata, options, counts, preview, runs, cached responses, raw/details and CSV with removed grants and visibility revisions. For arbitrary SQL confirm approved inputs and that aggregate outputs respect source-side policy. Assert protection of sensitive material in errors, audit logs and diagnostics. | Test synthetic action matrix in CI, verify real topology and TLS/egress preproduction. |
| Concurrency, stale requests and snapshot | Delay old request A, finish B, then release A. Verify B's rows and export context remain active. Switch accounts and revoke permissions while data is cached. Cancel in-flight read/export and check release of DB resources. Replay count/page inside one snapshot under a fixture writer. Verify separate live exports disclose freshness differences. Exercise concurrency and bounds across sources and configure budget tests for cold/warm conditions. | Deterministic concurrency integration, sustained load and soak in reference environment. |
| Export and compatibility | Use parsed CSV comparisons with ordinary literal markers, embedded quotes/comma/newline, null/empty distinctions and exact large/decimal values. Check sort, top-N and entire-result modes, permission/provenance and browser cancellation. Freeze legacy JSON, dual-path compare and validate additive migration/rollback with revisions and independent report grants. | Per-PR 50K boundary and representative legacy assets. Scheduled 100K+ export, supported spreadsheet clients and rollback rehearsal. |

Before a release, record baseline revision, MySQL and session configuration, seed/oracle versions, role, effective definition and filters, expected/actual values, fixture output and whether the observation was a unit, HTTP, browser or deployment test. Track performance with p50/p95 only after enough samples, queue wait, DB and app time, resource bounds, payload size and error rate. Keep performance, permission and numerical tolerances explicit. Money and identifiers compare exactly after documented scale normalization.
