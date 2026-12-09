# Initial Phase 1 implementation and validation

8 December 2026. The [tracker](TRACKER.md) keeps the original findings and their priority. This page records the repair evidence and the remaining decisions.

| Finding | Implemented behavior | Verification and remaining scope |
| --- | --- | --- |
| DM-01 · Join grain | Widget query and CSV use the existing report grain validation and physical MySQL keys. For a multi-hop query the check walks the join tree from each sensitive measure's table. | CAL-04 blocked the inflated parent total in JSON and CSV. CAL-20 and CAL-25 returned the independently summed line quantity for safe one-hop and multi-hop joins. |
| DM-02 · Filter applicability | A SQL widget stops when a requested filter cannot be bound. A structured widget identifies unrelated runtime filters on its tile. For those filters export is unavailable, and the API also rejects the export. Values from prior requests are hidden while a changed filter is loading. | CAL-05 verified blocking in JSON and CSV, with unchanged unfiltered SQL totals. CAL-06 verified filter disclosure and CSV rejection. |
| DM-03 · Calendar boundaries | Widget date-only range ends on DATETIME or TIMESTAMP are exclusive of the next midnight in the database session. Explicit timestamp endpoints retain their inclusive range semantics. Invalid calendar dates are reported. | CAL-02 returned 190.06 and CAL-24 rejected February 31. Source and display time-zone defaults, timestamp presentation and DST behavior remain open. |
| DM-04 · Exact values | The driver preserves BIGINT values outside the JavaScript safe integer range. Widget DECIMAL values retain the existing numeric representation when they serialize to the same decimal and retain exact text otherwise. Exports preserve exact values. Chart axes use approximate coordinates and tooltips use the source values. Prior-period deltas are withheld when inputs cannot be represented safely. | CAL-12, CAL-13 and CAL-21 passed. Component tests verified the exact decimal and ID display. |
| DM-05 and DM-06 · Schema imports | Both routes validate supported Prisma model declarations before altering metadata. Basic model and field mappings resolve physical names. Empty, malformed or truncated model input returns HTTP 400. | ING-04 to ING-07 passed. Full Prisma syntax, exotic physical identifiers and dependency-aware replacement are separate cases. |
| DM-09 · Missing values | KPI displays Unavailable. Charts leave gaps or omit missing slices and label partial or unavailable data. A genuine zero remains numeric. | CAL-22, CAL-23, two component tests and a real Chrome walkthrough passed. |
| DM-12 · Startup and TLS | Production boot requires provisioned JWT and encryption keys. Production blocks demo login credentials and seeding. When a customer connection has TLS enabled, the app verifies the certificate chain and server identity. | Production startup regression verified both absent keys and demo seeding. The normal Test Connection API rejected the untrusted certificate on the disposable MySQL instance. A CA-backed production-like connector and the actual deployment configuration remain to be verified. |
| DM-13 and DM-19 · Open decisions | Viewer execution policy and currency aggregation remain open. | Restricting admin execution to saved widget IDs changes the current request contract. Mixed-currency totals need an agreed per-metric currency or grouping policy before release. |

## Regression evidence

- The [Phase 1 result](qa/phase-one-evidence-2026-12-08.json) records 36 matching and two failing primary probes, plus 10 matching and two failing lifecycle probes. The remaining failures are CAL-10 (aggregate table row count), LIF-03 (invalid persisted widget), EXT-04 (incompatible refresh) and EXT-06 (incompatible replacement). The original five report workflow tests passed.
- Chrome on the isolated app showed **Unavailable** and **No numeric values available** for UNMAPPED_STATUS. PAID showed **$250.04**. In the generated overview, order SO-105 showed a real **$0**.
- Before a production rollout, confirm the existing encryption key can decrypt saved source credentials. A deployment currently using a development fallback needs an approved key migration. TLS-enabled sources need a certificate valid for the configured hostname and a chain trusted by the Node process. Verify both in preproduction before changing deployment configuration.

## Repeat targeted checks

Run the [accuracy and lifecycle fixtures](qa/README.md) with disposable MySQL. From the repository root, build the server with `npm run build --workspace=server` and run `node --test server/test/production-startup.test.mjs`. From `client`, run `node --import tsx --test test/widget-values.test.tsx`.

## Authoring and source recovery

8 December 2026. [Strict regression evidence](qa/authoring-evidence-2026-12-08.json) records 41 matching primary checks and 14 matching lifecycle checks. The five existing report tests passed.

| Finding | Implemented behavior | Verified |
| --- | --- | --- |
| DM-07 · Invalid widget saves | Create and edits that replace a query share the executor’s configuration schema and run query preparation before changing a saved widget. Authoring accepts the existing object and serialized JSON forms. | LIF-03 blocked an unknown table. LIF-06 rejected malformed JSON and retained the prior widget. LIF-07 accepted a valid update. |
| DM-08 · Aggregate row count | Ungrouped aggregates represent one result row. Grouped totals count groups, and a non-aggregate query counts source rows. | CAL-09, CAL-10 and CAL-26 verified grouped counts, the one-row aggregate, an empty aggregate and a request beyond its last page. |
| DM-11 · Schema refresh | A scan checks removals of previously available references against saved structured reports, widgets and page filters. A conflicting scan returns 409 with affected item names and fields. It preserves the metadata. If the physical source has already changed, the report read and export return `REPORT_SOURCE_UNAVAILABLE`. | EXT-04 confirmed the conflict, retained metadata, affected items and unavailable report and export. EXT-05 verified recovery after restoring the column and rescanning. |
| DM-11 · Dashboard source replacement | The proposed source must have the visible tables and fields used by the dashboard’s saved structured assets. Saved SQL is prepared against the candidate without returning rows. A conflict preserves the existing link. | EXT-06 verified rejection with the original 25.00 report available. EXT-13 verified a compatible switch. EXT-14 verified preflight on a dashboard with a saved SQL report. |

In Chrome, the assigned report showed **Report unavailable** while the source column was renamed. After the column was restored and the source rescanned, **Retry Query** returned **20.00** in the same report-only session.

The new checks cover missing tables and fields. Same-name type changes, changing connection details in place, and impact analysis for custom SQL during schema refresh remain open. A replacement SQL probe establishes that the query can prepare on the candidate. Business equivalence across different sources still requires reconciliation. The saved-widget authorization and currency decisions remain open.

## Connection wizard recovery

8 December 2026. DM-10 is fixed for the connection wizard used by the super-admin hub and Data Sources.

- Connect & Auto-Scan reads MySQL’s schema and declared foreign keys before saving. The source, metadata and declared relations are written in one platform transaction. Additional relationship discovery runs after that save. If discovery fails, the wizard retains the usable connection and tells the user the suggestions are unavailable.
- Wrong credentials, an empty source, a timeout, and cancellation during preflight leave no source entry. The form retains the connection details on failure so the user can correct the password and retry. If the platform transaction has committed by the time the user closes the wizard, Data Sources contains the completed connection.
- The wizard identifies a matching source by host, port, database, MySQL username and TLS setting. Concurrent wizard submissions for the same identity publish one source. The wizard offers explicit reuse of a scanned source or directs an incomplete source to its settings. The existing standalone source-creation and credential-editing APIs retain their existing workflows.
- In Chrome, the super admin corrected a bad password without re-entering the other details. The wizard scanned two tables, showed one saved foreign key, then offered the saved source after a repeat submission. Reusing it and launching a dashboard showed two orders and ₹200, matching the fixture.

The [connection suite](qa/connections.mjs) exercises the bad-password retry, empty schema, stalled handshake, abort during preflight, concurrent submits, incomplete legacy source, and a live dashboard query. It uses disposable databases and cleans up the fixture grants and records.

## Saved widget authorization

9 December 2026. DM-13 is implemented for the saved-widget API and the dashboard client.

- Saved single queries and CSV exports take a dashboard ID, page ID and widget ID. Batch requests take saved widget IDs from the same page. The server loads the saved query definitions and applies the dashboard grant before running them. CSV exports require both read and export permission.
- Dropdown options and runtime filters use saved controls on the current page. A chart selection must come from that page’s saved chart dimension. A time-grain override changes the saved time dimension. Viewers receive the chart metadata needed to render, while saved SQL stays on the server.
- Super admins use the preview routes for unsaved queries and preview exports. The existing prompt-based authoring surface is also super-admin-only. Dashboard lists and details use the same read permission as widget execution.

| API | Request scope |
| --- | --- |
| `POST /api/widgets/query`, `POST /api/widgets/export` | `dashboardId`, `pageId`, `widgetId`, optional runtime controls |
| `POST /api/widgets/query-batch` | `dashboardId`, `pageId`, `widgets` as saved IDs and optional per-widget options, plus optional page runtime controls |
| `POST /api/widgets/slicer-options` | `dashboardId`, `pageId`, `slicerId` and optional search or limit |
| `POST /api/widgets/preview`, `POST /api/widgets/preview/batch`, `POST /api/widgets/preview/export` | Super-admin preview with a draft query definition |

The [report regression suite](../../server/test/report-workflows.test.mjs) passed six tests on MySQL. It exercises report-only and dashboard grants, read and export permissions, revocation, author preview, dropdown values, cross-filtering, and time-grain changes. The saved structured and SQL widget exports each returned all 50,025 fixture rows. The 55 strict audit checks and seven connection tests passed. In the browser, a view-only admin changed the Status filter and time grouping. The saved Shipment filter returned one matching row, the SQL widget explained its filter limitation, and authoring and CSV controls were absent.

Deploy the API and frontend together. Integrations using the earlier widget payload need to send saved IDs or use an authorized author preview. This change covers widget execution. Raw-table browsing and standalone report assignments continue to use their own policies.

## Currency scope and report authoring

Structured money totals use a single currency or an explicit currency grouping. For tables with a currency column, a saved exact filter or widget currency code scopes the rows. Grouped totals require a currency column in the output. Bar charts use currency as their only grouping, and tables can group by currency alongside other fields. Missing or invalid codes block grouped results and their CSV exports. A fixed code appears in result and export labels.

For tables without a currency column, confirm the default currency in Data Sources if all amounts share that unit, or set a code on the individual widget. Existing symbols such as `$` and `₹` require confirmation. Review existing money widgets and reports before rollout. Custom SQL authors must explicitly scope or group money in the SQL itself. A currency-formatted pinned SQL metric also requires the author to declare the unit. Exchange-rate conversion is outside this release.

| Workflow | Behavior |
| --- | --- |
| Edit widget | Super admins can edit the stored SQL or structured query, preview up to five rows, and save through the existing widget validation. Structured widgets use separate Visual fields and Query definition views. Structured KPI cards also have a Generated SQL view with ordered parameters. Switching between Query definition and Generated SQL keeps the JSON draft. The canvas includes applicable dashboard filter selections, and the Report Builder uses the widget settings. |
| Report Builder | Back to Reports and KPIs keeps the open report draft available to resume. Switching the builder mode keeps its draft during the visit. Discard is explicit. |
| Report table | The toolbar offers 10, 25, 50, or 100 rows per page. Changing the selection returns to page one. CSV uses the full filtered result. |
| Admin home | Assigned reports appear within the corresponding accessible dashboard card. Users with report-only access get a direct report card and retain report-level permissions. |

The [MySQL regression](../../server/test/report-workflows.test.mjs) checks USD and INR totals against independent SQL, plus fixed and grouped widget CSVs, structured report CSVs, missing currency codes and role scope. Browser checks exercised SQL and structured query edits through reopen, report draft recovery, row-count changes and report-only access.
