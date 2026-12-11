# DashMint project guide

Updated 11 December 2026 · Repository baseline `d4432d2`

DashMint connects to MySQL, discovers usable data, and turns reviewed business definitions into interactive dashboards, reports, and CSV. The project uses deterministic rules for modeling, filtering, query execution, and reconciliation. Report trust depends on a clear definition, an authorized data scope, and a result that agrees with an independent expectation.

**Current scope is local development.** Use local sample databases and disposable MySQL fixtures for development and validation. Production deployment, source provisioning, and asset migrations are outside this scope.

## Roadmap and current status

There are **five phases, numbered 0 through 4**. Phase 0 defines the rules. Phases 1–4 deliver and verify the platform improvements.

| Phase | What improves for DashMint users | Current status and acceptance |
| --- | --- | --- |
| **0 · Define the rules and baseline** | Agree what measures count, which business dates and currencies apply, who can see detail, and how to verify a result. | A local audit, fixtures and independent SQL establish the baseline. Release owners still need to approve business definitions, fiscal and FX conventions, data-access boundaries, freshness and performance budgets. |
| **1 · Make queries, filters and exports trustworthy** | Apply the intended join and filter, avoid duplicate counting, preserve exact numbers, and enforce access consistently. Use the same order and scope in the dashboard, report and CSV. | BI‑01–08 are implemented in the workspace. Later fixes cover explicit filter rejection, paging, CSV, permissions and query bounds. The focused local MySQL workflow verifies supported cases. |
| **2 · Reuse reviewed measures and explain results** | Publish one approved measure for use across visuals and reports. Pin typed SQL templates, chart inventory at daily close, and inspect the rules behind a value. | **Implemented for the local pilot.** The remaining work added immutable source-scoped SQL revisions, daily calendar snapshots, verified fact keys, named business dates, and measure-owned relationship paths. The acceptance scope is the same reviewed definition and filter context across supported preview, dashboard, report and CSV paths. |
| **3 · Guide users from connection to publication** | Explain data quality, propose useful metrics and charts, show why a suggestion was made, and help users review, publish and drill into reports. | Bounded profiling and reversible dashboard generation are available. Guided publication, richer quality feedback, and approved drill paths remain open. Acceptance requires independently reconciled results for the six business domains and a recoverable, keyboard-accessible workflow. |
| **4 · Prove scale and release readiness** | Keep queries and exports responsive under concurrent use, preserve correctness when requests overlap, and verify security and recovery in the deployment environment. | Local CI, pool limits, batching and read budgets exist. Reference-environment load, cancellation, isolation, spreadsheet behavior and migration/restore rehearsal remain open. Acceptance requires meeting the agreed budgets with accurate results and access checks, including concurrent queries and a complete 100K-row CSV. |

Continue guided generation and publication in Phase 3. The project scope remains local development.

## System and capabilities

The Next.js client owns the connection wizard, model settings, dashboard canvas, visual report builder, and SQL Studio. Express resolves saved definitions, authorizes requests, prepares queries, and streams CSV. Prisma stores DashMint metadata, saved configurations, assignments, revisions and audit records. Source facts are read through MySQL connections. [API registration](../server/src/index.ts) · [Metadata schema](../server/prisma/schema.prisma) · [Canvas](../client/src/components/bi/PowerBiCanvas.tsx)

| Area | Supported today | Remaining work |
| --- | --- | --- |
| Connection and discovery | Connection testing and reuse, schema introspection, primary/foreign key metadata, field classification, mapped Prisma import, manual relationship review, and compatibility checks on source changes. [Wizard](../client/src/components/ConnectDatabaseWizard.tsx) · [Introspection](../server/src/services/introspect.ts) · [Source compatibility](../server/src/services/sourceCompatibility.ts) | Record relationship provenance and business roles. Review privacy and grants when publishing a source. |
| Modeling and profiling | Friendly labels, field visibility, bounded profiling of visible columns, and immutable reviewed measure revisions. A measure publishes after its result matches independently supplied evidence. [Analytics model routes](../server/src/routes/analyticsModel.ts) · [Measure contract](../server/src/services/semanticMeasures.ts) | Declare fact grain and compound keys, join roles, dimensions and hierarchies, units, fiscal calendars, effective dates and currency/FX rules. Add targeted duplicate, orphan, category, invalid-date and drift checks within explicit budgets. |
| Query paths and interactions | Structured reports and widgets support dimensions, aggregations, qualified joins and supported grain checks. Saved pages support date/dropdown filters and categorical chart selections. SQL Studio supports approved authored SELECTs, CTEs and subqueries, typed inputs, and declared result filters. [Report planner](../server/src/services/query.ts) · [Widget planner](../server/src/services/biQuery.ts) · [SQL execution](../server/src/services/customSql.ts) · [Join grain checks](../server/src/services/reportGrain.ts) | Share more filter and query planning across entry points. Make applicability, date role, pre-aggregation, aggregate and result filters visible. Validate mixed grains and bridges before enabling them. |
| Generation and presentation | Deterministic schema-based starter dashboards, reviewed distinct-count KPI preview and append, editable KPI cards and charts, and recovery revisions for replacement. [Generator](../server/src/services/autoDashboard.ts) · [Canvas](../client/src/components/bi/PowerBiCanvas.tsx) | Extend reviewed recommendations to trends and breakdowns when supported. Label inferred rules and add governed drill paths with independent detail permission. |
| Trust, access and export | Author SQL inspection, saved-ID query authorization, dashboard or report sharing, separate detail grants for new assignments, restricted SQL accounts, and shared streaming CSV. [Widget routes](../server/src/routes/widgets.ts) · [Assignments](../server/src/routes/assignments.ts) · [Restricted SQL](../server/src/services/restrictedSql.ts) · [CSV](../server/src/services/csv.ts) | Show metric revision, effective filters, freshness, validation evidence and contributing data under the correct grants. Keep zero, NULL, empty result, permission denial, invalid calculation and query failure distinguishable. |
| Runtime and caching | Per-source connection pools, bounded requests and batches, client result keys, and read snapshots for supported count/page or comparison queries. [MySQL connection policy](../server/src/lib/customerMysql.ts) · [Widget endpoints](../server/src/routes/widgets.ts) | Reuse authorized metadata per batch where measured. Measure latency, memory and cancellation before adding shared result caching. Any shared cache requires reauthorization and keys that include principal/policy, source, definition revision, query context and freshness. |

The target workflow is **Connect → Discover → Profile → Configure measures → Generate → Filter → Validate → Publish and export**. Keep the current client/server monorepo and reuse the existing editors, saved definitions and export transport. Publish only reviewed metric definitions with an explicit grain, aggregation, time role, units and filter scope. Recompute ratios and distinct totals at the requested grain. Add production schema changes through versioned updates and verify them against existing assets.

### Phase 2 authoring rules

**Reviewed measures.** Use Data Model → Measures and profiling. Choose the source field, aggregation and any fixed condition. Supply a business definition and independent expected value. Optionally name the business date, declare the fact key and record approved filter paths. MySQL verifies the key is physically unique and non-NULL, including compound keys. A distinct-count field can differ from the fact key. Widgets resolve paths from the selected revision, and structured reports with a filter on a covered field require its approved forward join path. Reports and widgets can link to the published revision, so a new revision leaves previous definitions available. Ratios divide the aggregate numerator by the aggregate denominator, with NULL for a zero denominator. Existing installations need the additive [measure catalog update](../server/prisma/updates/2026-12-11-measure-revisions.sql).

**Generate a reviewed KPI.** In the dashboard’s edit mode, choose a published distinct-count revision under **Reviewed measure**, then select **Review KPI**. The preview shows the measure name, revision, definition, and current value for all dates under its saved rules. **Add KPI page** appends a page linked to that revision, with a date slicer for its declared business date. Existing pages and widgets stay in place. If the count or proposal changes before confirmation, preview it again. An existing KPI for the same revision prevents a duplicate append. [Reviewed KPI generation](../server/src/services/autoDashboard.ts#L940)

**Rolling inventory.** Choose the observation date, the entity keys such as SKU and warehouse, a unique non-NULL row key to break timestamp ties, and a reviewed default date. Carry-forward selects the latest eligible reading per entity up through the selected day. Same-day uses readings from that day. Single-date mode uses the ending date. For a daily trend, select **Plot one inventory snapshot per day** in the widget editor or **Create daily trend report** from the reviewed measure. The trend accepts up to 90 days and defaults to the 30 days ending at the selected or reviewed date. Additional filters apply independently to each day’s selected observations. An empty day or a selected NULL quantity yields NULL, and the chart, report and CSV retain that date. [Snapshot planner](../server/src/services/rollingSnapshot.ts)

**Typed SQL.** In SQL Studio or the SQL widget editor, place a value slot such as `:status` at the intended expression and declare it, for example `[{"name":"status","type":"text","defaultValue":"SUCCESS"}]`. Supported types are text, calendar date, signed 64-bit integer, exact decimal and boolean. Supply dates and exact numbers as strings. NULL needs explicit permission in the declaration. Standalone reports use stored defaults. Widgets can also bind a single selected value or the `from` and `to` bounds of a date filter. An inactive filter uses the default. A filter field has one binding stage. Runtime values use MySQL prepared statements, with SQL structure supplied by the author. Preview metadata is tied to the SQL and the declaration draft. [Parameter compiler](../server/src/lib/sqlParameters.ts)

**SQL template revisions.** In SQL Studio, name the draft, run its preview, and select **Publish draft as revision**. Load any saved revision for the source to pin a report or widget to that SQL and its typed defaults. Dashboard bindings remain specific to the widget. Detach the draft to edit it and publish a new revision. A later revision leaves existing pins intact. Saved execution and CSV reject a mismatched or unavailable revision. For an existing local DashMint metadata schema, apply the additive [SQL template catalog update](../server/prisma/updates/2026-12-11-sql-template-revisions.sql). Disposable environments use the Prisma setup. [Template pin validation](../server/src/services/sqlTemplates.ts)

**Filter inspector.** Open **Filters used** on a dashboard KPI, chart, table or widget preview. It shows the inputs that the successful result used, including page filters, chart selections, saved widget rules, measure conditions, and SQL defaults. It distinguishes source-row predicates, independent and same-line relationship matches, snapshot selection and filtering of the selected snapshots, SQL parameter slots, and filters on returned SQL rows. It also shows the actual previous date window when a KPI runs a comparison. A rolling snapshot uses the end date only. Super admins see saved filter and default values. Dashboard viewers see their selected values and can see when a saved rule or SQL default applied, with the saved value redacted. Conditions written directly into authored SQL remain part of the SQL definition. Results rejected for incompatible filters show the query error. CSV keeps its existing columns and uses the shared query plan. [Widget query execution](../server/src/services/biQuery.ts) · [Inspector UI](../client/src/components/bi/WidgetFilterInspector.tsx)

New snapshot and parameter definitions opt in through existing saved JSON. For a rollback to an older application version, revert dependent definitions first and retain the measure catalog and published evidence.

## Improvement tracker

The BI IDs identify confirmed baseline defects or limitations. The status column records the current workspace contract. Deployment assumptions and future architecture are tracked separately below.

| Finding | Severity | Status and code evidence |
| --- | --- | --- |
| BI‑01 · Child filters could match different lines | High | Implemented explicit same-line matching. Existing widgets use independent child matches unless opted in. Order 101 qualifies when SKU and quantity can match separate lines. [Widget planner](../server/src/services/biQuery.ts) |
| BI‑02 · Multi-hop reports lost the source table | High | Implemented qualified join sources. Legacy base-table joins retain their behavior, and ambiguous legacy definitions receive a review warning. The approved multi-hop fixture joins both lines to the `223.00` payment. [Report planner](../server/src/services/query.ts) |
| BI‑03 · Unsupported filters could broaden reports | High | The four supported operators are validated. Unsupported filters fail on save and existing invalid definitions require repair for query and CSV. The intended shipped-order fixture returns only order 11 at `307.00`. [Report planner](../server/src/services/query.ts) |
| BI‑04 · A SQL KPI could take the first of several rows | High | A KPI requires a value alias and accepts at most one row. SQL charts, tables and standalone reports continue to support multi-row results. [SQL execution](../server/src/services/customSql.ts) |
| BI‑05 · SQL could read hidden catalog fields | High | Approved view-only SQL access is implemented and verified on synthetic fixtures, including the [IFACET enrollment case](#ifacet-enrollment-fixture). [Read policy](../server/src/services/restrictedSql.ts) |
| BI‑06 · Related filters could choose an ambiguous path | High | Reject unresolved path ambiguity. Six reviewed IFACET widgets received an explicit direct-order binding in local metadata. Single-path and same-line contracts remain supported. [Path resolver](../server/src/services/filterPaths.ts) |
| BI‑07 · KPI percentage comparisons could lose precision | Medium | Preserve exact inputs and round once using the existing adjacent comparison windows. [Decimal comparison](../server/src/services/decimalComparison.ts) |
| BI‑08 · Widget table and CSV order could differ | Medium | Apply requested native MySQL sorting before the widget row limit and reuse the order for export. The saved order is the default. [Widget planner](../server/src/services/biQuery.ts) |
| BI‑09 · Results could omit an active filter | Medium | Reject unapplied structured filters. Authored SQL supports explicit inputs and result bindings. The filter inspector shows the stage used for successful results and identifies SQL defaults. [Filter planning](../server/src/services/biQuery.ts) |
| BI‑10 · Paging order and read consistency | Medium | Supported raw/structured reads use stable ordering and a shared snapshot for counts and page results. Review keyless sources and authored SQL order. A later export is a separate read. [Report planner](../server/src/services/query.ts) |
| BI‑11 · CSV interpretation and export size | Medium | Browser downloads use spreadsheet mode and widget exports have a browser size bound. Raw CSV is the API default. Verify supported spreadsheet clients and load/cancellation behavior. [CSV transport](../server/src/services/csv.ts) |
| BI‑12 · SQL Studio could reuse a stale preview | Low | Preview output is tied to the exact SQL and parameter draft. [SQL Studio](../client/src/app/super-admin/dashboards/%5Bid%5D/components/CustomSqlStudio.tsx) |
| BI‑13 · Viewer metadata and raw-detail access | Medium | New assignments can grant detail separately. Legacy JSON grants retain read-derived detail scope. Raw CSV also needs export permission. Existing grants and deployment boundaries still need review. [Assignments](../server/src/routes/assignments.ts) |
| BI‑14 · Query capacity | Medium | Finite read, paging and pool budgets and bounded widget batches are in place. Measure sustained concurrency, latency, memory and cancellation on the reference deployment. [Widget endpoints](../server/src/routes/widgets.ts) |

**Architectural recommendations.** Prioritize a shared filter disposition and run context, then add model policies only as reviewed domain cases need them. Use deterministic recommendations from profile and model evidence. Require source visibility and assignment checks before query, detail and export. Keep reports reproducible with measure and SQL revisions, relevant dates and independent reconciliation.

**Checks for a future release.** When deployment is in scope, verify tenant and row-scope isolation, source TLS and read-only grants, secret handling, network boundaries, migration and restore, and query/export budgets. Local business accuracy checks compare results with an independent expectation for the approved definition.

## Validation and release gates

| Evidence | Verified result and scope |
| --- | --- |
| Latest report workflow | **21 checks passed** on disposable MySQL 8.4.7. The Phase 2 extension verified SQL revision v1 returning **16** and v2 returning **1** with different stored defaults, rejected drift on a pinned report, and kept v1 pinned in saved execution and CSV. Daily inventory reconciled the same ordered dates across preview, dashboard, report and CSV, including NULL days and **130.00** carry-forward versus **90.00** same-day on the selected date. The measure tests verified a compound key, rejected one half of that key as the fact grain, and reconciled a named date role and approved customer relationship path. Browser checks covered the daily inventory charts and switching SQL template revisions in preview. Server build, client TypeScript, targeted lint and Tailwind checks passed. [Report workflow](../server/test/report-workflows.test.mjs) |
| Saved sample dashboards · 11 December 2026 | **32 structured widgets on four pages** reconciled to independent MySQL queries. All **160 query comparisons** and **32 combined-filter CSV comparisons** matched. Tested scopes covered all time, date, category, combined and cross-visual selections. Saved samples distinguish recorded payment amounts, configured prices and leave requests from broader business measures. The IFACET authored enrollment assets were tracked separately. [Independent QA oracles](audit/qa/oracle.sql) |
| Historical performance baseline | Local results included six concurrent 1M-row batches at 893–1,738 ms, a broad Chrome filter at 2.86 s, and a 100K-row CSV in 637 ms. These short runs provide comparison points for sustained-load and reference-deployment validation. [Scale fixture](audit/qa/scale.sql) |
| Repeatable validation | The checked-in workflow builds the app and runs the MySQL report workflow with disposable test data. [CI workflow](../.github/workflows/bi-validation.yml) |

### Golden business scenarios

These are target fixture expectations for domain acceptance. Treat organization-specific policy and inputs as explicit review decisions.

| Domain | Expected result and accuracy boundary |
| --- | --- |
| Education and enrollment | Three eligible enrollments from two learners and two completions produce a completion rate of 2/3. Attempts belong to the intended enrollment. Course subtotals overlap for distinct learners. Exercise enrollment and completion date roles and authorized detail. |
| E-commerce | The fixture has four paid orders totaling **250.04**, and **190.06** on November 1. SKU A and quantity 3 on one line match zero orders. Separate-line conditions match order 101. Use order or line grain explicitly and validate bridge overlap and fan-out. |
| Finance and refunds | USD captured **150.00**, posted refunds **70.00** and net **80.00** produce a **46.67%** posted refund rate before any conversion. Include partial and full refunds and keep pending movements out. Reconcile by currency and use approved FX for combined totals. |
| Inventory | Warehouse counts of 100 and 40 on day one, followed by a new 90 reading for the first warehouse, give carry-forward **130** and same-day **90** on day two. Validate timestamp ties, a missing balance, a warehouse filter, and one independent as-of calculation per chart point. |
| Sales and customer analytics | Three won deals of four closed yield **75%**. Monthly buyer counts of 2 and 2 can represent only 3 distinct buyers over the period. A weighted ratio of 23/110 yields about **0.20909091**. Use stable customer identity and a reviewed historical segment rule. |
| Rental and bookings | Two units over three nights provide six unit-nights. One outage leaves five available. Three confirmed occupied nights produce **60%** occupancy. Use half-open stay intervals, exclude cancellations and test zero capacity and overlapping bookings. |

Keep golden expected values independent of DashMint’s compiler. In CI, verify exact values, applied filters, outcome codes, permissions and CSV across the supported preview, dashboard and report paths. Before release, exercise fiscal boundaries and time zones, 1:N and M:N, scope changes during cached reads, reordered requests, cancellation, keyboard/narrow layouts and supported spreadsheets. Record fixture version, deployment context, expected/actual values and the validation layer. Compare money and identifiers exactly after documented scale normalization.

### Run the QA tools

Use a disposable loopback MySQL 8 instance and a separate local API. Use `dashmint_review_platform` for the report workflow. Load the [bundled e-commerce fixture](../sample-databases/01_sample_ecommerce_db.sql) and seed the platform for that workflow. The broader QA probes also load [fixtures.sql](audit/qa/fixtures.sql) and [scale.sql](audit/qa/scale.sql), with expectations in [oracle.sql](audit/qa/oracle.sql) and [expected.json](audit/qa/expected.json). Use a synthetic reader with SELECT and SHOW VIEW on the appropriate fixture schemas. Use the disposable operator URL for fixture creation and cleanup.

```powershell
# Set the profile before starting the isolated API. Substitute its MySQL port.
$env:DASHMINT_RESTRICTED_SQL_SOURCES = node server/test/restricted-sql-fixture.mjs 13389
# Point these variables at the isolated API.
$env:DASHMINT_REPORT_TEST_URL = 'http://127.0.0.1:15084'
$env:DASHMINT_AUDIT_API = $env:DASHMINT_REPORT_TEST_URL
$env:DASHMINT_AUDIT_MYSQL_PORT = '13389'
# Supply the disposable operator URLs in DASHMINT_REPORT_TEST_DB and DASHMINT_AUDIT_PLATFORM_DB.
npm run test:reports --workspace=server
node docs/audit/qa/run.mjs --strict
node docs/audit/qa/lifecycle.mjs --strict
node --test docs/audit/qa/connections.mjs
```

The QA probes create and mutate synthetic fixtures and accounts. Run the quantitative probe before lifecycle checks. For a separate read-only review of platform field visibility and assignments, build the server, provide the approved metadata connection as `DASHMINT_VISIBILITY_AUDIT_DB`, and run `node docs/audit/qa/sensitive-access.mjs`. [Visibility review tool](audit/qa/sensitive-access.mjs)

## IFACET enrollment fixture

The local MySQL regression recreates the enrollment case with synthetic data and verifies both chart definitions and both report definitions against an approved view. The view exposes summary counts, with the learner key confined to the view definition. The regression also checks the restricted reader and CSV paths. Use the disposable fixture workflow above. The production rollout is outside the local roadmap. [Enrollment view SQL](audit/sql/ifacet-enrollment-v1.sql) · [MySQL report workflow](../server/test/report-workflows.test.mjs)

The **Unique Learners** pilot uses a separate [local enrollment-events fixture](audit/qa/ifacet-reviewed-enrollments.sql). Load it into an empty disposable MySQL schema and connect that schema as an education source. Publish a reviewed measure on `enrollment_events` with `COUNT_DISTINCT(learner_key)`, business date `enrolled_at`, and the saved condition `eligibility = eligible`. The independently expected all-date value is **2**. Learner L1 has repeat records and enrolls in two courses, the fully refunded record is ineligible, and the missing learner key contributes no learner. Selecting April 2026 yields **1**, which also applies to widget CSV. The fixture supplies eligibility explicitly for this local pilot.

## IFACET payments by partner

The local IFACET catalog records `payments.order_id → orders.id` and `orders.partner_id → partners.id`. Both target IDs are cataloged as primary keys. For customer payments attributed to the order’s partner, use one row per payment, left-join through those keys, then group by partner ID. Use one confirmed currency for the dashboard visual, or include currency as a grouping column in a structured report. A NULL partner can have an unassigned group. Review the included payment statuses, date, amount and treatment of refunds before publishing. The `partner_share` table is a separate candidate for amounts owed or paid to partners. Confirm its row grain and business meaning before creating that measure. This check used local metadata.

## Historical references

The earlier audit, separate tracker, validation records, sample reconciliation, rollout note and fixture README are available in Git at `d4432d2`. That revision preserves the original impact inventories, DM finding IDs, detailed fixture runs and historical phase numbering. This guide defines the current phase and status terminology.
