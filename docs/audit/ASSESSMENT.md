# Dashmint architecture and workflow assessment

The baseline is local commit 405a395 on 8 December 2026. It includes the earlier report-only access, visual-report join validation, and streamed exports. The audit uses synthetic data on an isolated local instance. See the [tracker](TRACKER.md), [accuracy matrix](ACCURACY.md), and [test fixtures](qa/README.md).

## System map

```mermaid
flowchart LR
    WEB[Next.js app] --> API[Express routes and authorization]
    API --> PLATFORM[(Prisma platform MySQL)]
    API --> SCAN[Schema and relation discovery]
    API --> TABLE[Raw table query]
    API --> REPORT[Structured report query]
    API --> WIDGET[Visual widget query]
    API --> SQL[Custom SELECT wrapper]
    SCAN --> SOURCE[(Customer MySQL)]
    SCAN --> PLATFORM
    TABLE --> SOURCE
    REPORT --> SOURCE
    WIDGET --> SOURCE
    SQL --> SOURCE
    TABLE --> CSV[Shared CSV stream]
    REPORT --> CSV
    WIDGET --> CSV
    SQL --> CSV
```

| Responsibility | Implementation and boundary |
| --- | --- |
| Web app | Next.js App Router provides super-admin and admin shells. Axios sends session cookies, TanStack Query caches server responses, Zustand holds viewer filters, and ECharts renders chart results. [API client](../../client/src/lib/api.ts) · [Query provider](../../client/src/components/providers.tsx) · [Filter store](../../client/src/store/biFilterStore.ts) |
| Platform data | Prisma stores users, instance-wide roles, sources, dashboard/report grants, metadata, relations, pages, widgets and audit logs. One source per dashboard. Report and widget definitions persist several JSON strings. [Platform schema](../../server/prisma/schema.prisma) |
| Ingestion | MySQL rows stay at the source. Scans copy metadata, classify fields heuristically and load declared foreign keys. Relation discovery scores names and sample overlap. Prisma text import supplies schema metadata. Row import, cleansing and physical type repair are upstream tasks today. [Introspection](../../server/src/services/introspect.ts) · [Relation discovery](../../server/src/services/relationDiscovery.ts) |
| Execution | Raw tables and structured reports have separate compilation in one service. Widgets have their own filters, grouping, multi-hop joins and time comparisons. Custom SQL uses a separate derived-table path. Search, joins, dates, result types and totals can diverge. [Query service](../../server/src/services/query.ts) · [BI engine](../../server/src/services/biQuery.ts) · [Custom SQL](../../server/src/services/customSql.ts) |
| Measures | Each report or widget stores its own measure parameters. No reusable metric entity or version reference. A source-level currency symbol is a formatting default. Report serialization and chart rendering can use different numeric representations. [Schema](../../server/prisma/schema.prisma) · [BI types](../../client/src/lib/biTypes.ts) · [Chart](../../client/src/components/bi/ChartWidget.tsx) |
| Builder state | Server stores pages, layouts, widget configurations and slicer definitions. Selected page, active filters and in-progress edits are mostly local. Layout supports spans, height and arrow ordering. Generation can replace an entire canvas in a transaction. [Canvas](../../client/src/components/bi/PowerBiCanvas.tsx) · [Page routes](../../server/src/routes/pages.ts) · [Generator](../../server/src/services/autoDashboard.ts) |
| Exports | Query compilers share one CSV writer. Report and dashboard export use separate grants. Native downloads stream to the browser, while table widgets use a Blob after fetching the response. [CSV stream](../../server/src/services/csv.ts) · [Table widget](../../client/src/components/bi/TableWidget.tsx) |
| Isolation and operations | Users have global roles, dashboard access and report access. Audit writes are best effort. Console logs and a shallow health response are the primary runtime signals. Tenant boundaries, secret provisioning and production network controls require a separate deployment review. [Authorization](../../server/src/middleware/auth.ts) · [Audit service](../../server/src/services/audit.ts) · [Express entry](../../server/src/index.ts) |
| Suggestions | Rule-based generation ranks fields, facts and candidate metrics. The repo also contains an existing prompt UI and optional provider branches. The audit excludes provider calls. The roadmap uses deterministic suggestions and explicit user review. [Generator](../../server/src/services/autoDashboard.ts) · [Existing prompt service](../../server/src/services/aiPrompt.ts) |

## Feature coverage

**Verified** applies to the specific scenario exercised with evidence. **Failed** applies to a mismatch against an agreed or stated expected result. **Partial** means part of a feature is implemented or verified. **Blocked** identifies a missing prerequisite. **Untested** identifies an existing path that needs an explicit check.

| Capability | Status | Evidence and limits |
| --- | --- | --- |
| Super-admin onboarding and admin navigation | Verified locally | Local sign-in and route transitions exercised. Production credential provisioning, traffic policies and network conditions remain unverified. |
| Workspace creation | Partial | Dashboard and data-source creation exist. A workspace with its own membership and organization selector has no platform entity. |
| Live MySQL connection, scan and auto-generation | Verified for fixtures | Connection, declared fields, physical nullability and schema-derived generation checked. Other database engines do not have an implementation. |
| Prisma schema import | Failed | The parser keeps logical names from mapped fields. An invalid upload returned success and cleared fixture metadata. |
| Preparation, cleaning, custom calculations | Partial | Labels, visibility, field classification and custom SELECT exist. Row transformations, deduplication rules, a visual expression editor and a shared measure catalog are unimplemented. |
| Relations | Partial | Declared FK metadata, a reverse one-hop filter and manual add/list/remove verified. Multi-hop paths, inferred keys, edits and ambiguity need additional cases. |
| Raw table explorer | Partial | Read, descending ID sort and CSV escaping tested. An unsafe BIGINT value changes in transport. Keyboard sorting, large selections and pagination under concurrent writes need coverage. |
| Structured and custom SQL reports | Partial | A paid-order total reconciles across a structured report, widget and CSV. Selected SQL ratios reconcile. Related widget joins and SQL filter scope diverge. |
| Presets, templates and suggestions | Partial | One mixed-domain dataset produced three pages and 23 widgets. Preset mapping and each domain template need independent reconciliation. |
| Charts, KPIs and tables | Partial | Basic grouped and KPI results, donut and time-series paths exercised. All visual encodings, threshold behavior, responsive layouts and keyboard interaction need the matrix cases. |
| Save, edit and reopen | Partial | Chrome retained a saved chart type and title after reload. API checks verified page renaming, widget order and deletion. Invalid query configuration can be saved. |
| Dashboard/filter refresh and source replacement | Failed for incompatible changes | A new query reflected a source row update. Both an incompatible schema scan and replacement returned success before the saved report started failing. Restoring the column and rescanning recovered the report. |
| Assignment and CSV | Verified for tested grants | Report-only Chrome account sees the assigned report and cannot export. API access ended after revocation. Existing tests cover exact 50,025-row exports. Audit also checks escaping and a 100K-row export. |
| Share links, duplicates and revisions | Partial | Assigned report links exist. No separate share-link lifecycle, dashboard duplication, draft/publish state or version recovery was found in the audited route/model inventory. |
| Multiple datasets | Blocked by product model | Related tables in one source are supported. A report spanning independent sources requires a product, performance and isolation contract. |
| Audit log | Verified for listing | Real paginated audit route. Delivery under failure, retention and production correlation remain untested. |

## UX walkthrough and improved interaction

| Moment | Beginner and analyst observations | Proposed change and measure |
| --- | --- | --- |
| First visit | Main Hub, Data Sources and Dashboards are separate entry points. Source reuse is useful, but users need a clear distinction between the connected database and a dashboard. | Lead with **Connect a database** on an empty instance and **Create from existing source** when a connection is ready. Four of five first-time users reach a populated preview unaided within 10 minutes. |
| Connection and scan | Local host/root defaults make the flow look local. The scan summary can show zero auto-links on a schema with declared FKs. Analysts need evidence that the source reached is the one intended. | Treat credential verification and metadata scan as separate statuses. Show declared foreign keys, suggested links, selected database and reconnection steps. A failed scan resumes under the same source identity. |
| Dataset preview and preparation | Names, visibility and relations live in advanced screens. There is no preview step that explains grain, missing values or duplicate business references. | Show physical name, display label, type, sample scope, candidate key and visibility together. Keep bounded field profiling optional and defer broader transformation features. |
| Build a report | Visual Builder is the default, yet base tables, joins, per-column functions and sorting still assume SQL vocabulary. Analysts benefit from the separate advanced SQL surface. | Organize the flow as **Data → Fields and measures → Preview → Share**. Start with field role and business labels. Reveal physical keys and advanced joins when necessary. Validate the preview before sharing. |
| Build a dashboard | Automatic generation reaches charts quickly. Editor and advanced config are separate contexts. Controls do not explain which visuals a filter affects. | Put type, fields, metric, formatting and filters in a contextual panel. Show filter applicability and metrics’ grain/currency. Use keyboard move actions with visible order feedback. Add drag when persistence and recovery are proven. |
| Save/reopen/recover | Actions write directly. Replacing generated pages can discard customized configurations, and the filter lifetime is unclear. | Separate saved definition and viewer’s current filters. Provide a reversible replace or saved revision before regeneration. Preserve edits on validation failure. Define browser refresh and share URL semantics explicitly. |
| Handoff to admin | Assigned reports are easy to locate. Viewer search is useful, with limited discoverability for business/date filtering. Export and viewer context need to match. | Add a recipient preview, a concise applied-filter summary, and typed controls for declared report parameters. Capture roles, filters and metric versions in export metadata where approved. |
| Errors, narrow view and keyboard use | Existing UI sometimes shows generic failures. Standalone reports have sortable buttons, while raw table sorting and overlay clipping need attention. | Distinguish empty, unavailable, stale and inapplicable results. Adopt the standalone report’s sortable header pattern and make the table’s overflow container keyboard reachable. Test dialogs for focus entry/return and unobstructed content at 360, 768 and 1440 px. |

[Source wizard](../../client/src/components/ConnectDatabaseWizard.tsx) · [Report viewer](../../client/src/components/ReportViewer.tsx) · [Canvas](../../client/src/components/bi/PowerBiCanvas.tsx) · [Report builder](../../client/src/app/super-admin/dashboards/%5Bid%5D/components/ReportBuilderForm.tsx)

## Architectural direction

1. **Agree on query semantics first.** Define metric identity and grain, permitted filters, eligible population, missing values, currency code, decimal serialization, date/time-zone rules, totals and explicit filter outcomes. Turn these decisions into fixture-based contracts.
2. **Share a small query compilation core.** In focused changes, reuse field resolution, authorization inputs, join validation, date/filter parsing and result DTOs across structured reports, widgets and CSV. Keep the raw browser’s distinct browse semantics. Give advanced SQL explicit parameter bindings or a visible independent scope.
3. **Persist the minimum semantics needed.** Start with one versioned measure definition shared by existing consumers, and read existing saved JSON through a compatibility path. Evaluate ratios and weighted measures from grouped components. Resolve snapshot metrics by as-of context. Add expression features only after a specific approved workflow needs them.
4. **Version source metadata.** Preserve physical identities and relation cardinality. Stage scans and compare metadata changes before replacing the current version. Share schema metadata within one authorized request. Invalidate on scan, visibility/relationship and credential changes.
5. **Align authorization at execution.** Decide instance tenancy before rollout. Define permitted data and execution policy for the saved work each recipient can open. Keep report and dashboard grants independent. Apply the same policy to JSON, canvas and exports.
6. **Measure work at the owning layer.** Emit request IDs, safe query shape IDs, source revision, compile/execute/serialization timings, size and error classes. Bound concurrent work and timeouts per source. Start with validated indexes and request-local metadata reuse. Add precomputation only when measurements justify it.
