# Performance and scalability baseline

8 December 2026. Windows host with 22 logical processors and 31.5 GiB RAM, Node 22.13.1 and MySQL 8.4.7. API and customer DB shared the host over loopback. The browser used a Next.js development build. The [raw run](qa/evidence-2026-12-08.json) and [process sample](qa/process-evidence-2026-12-08.json) preserve timing evidence.

## Method

Four tables contain nested prefixes of the same deterministic data at 1K, 10K, 100K and 1M. Each has the same primary key and a status/date index. A four-widget batch calculates SUM, distinct customers, SUM by region and SUM by month. The selective workload uses PAID and the first two calendar days. Each scale has six HTTP samples per case, including the first application request at that size. Independent SQL checked row counts, SUM, distinct counts and the selective SUM prior to reporting the timings. MySQL and the app can reuse caches between samples. Report the median and range. With six runs a p95 would mostly describe the maximum.

## Measured results

| Source rows | Local SQL insert | Four widgets median and range | Selective four widgets median and range | Response |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 47 ms | 24 ms, 17–42 ms | 22 ms, 20–28 ms | 1.27 KB |
| 10,000 | 184 ms | 24 ms, 19–30 ms | 29 ms, 24–32 ms | 1.28 KB |
| 100,000 | 1,185 ms | 132 ms, 101–140 ms | 36 ms, 28–42 ms | 1.37 KB |
| 1,000,000 | 11,208 ms | 841 ms, 766–946 ms | 25 ms, 22–37 ms | 2.14 KB |

- **Source setup.** The app scanned 12 tables in 507 ms and generated three pages with 23 widgets in 64 ms. SQL insert times measure fixture population outside the app. Dashmint introspects existing MySQL tables.
- **Concurrent dashboards.** Six simultaneous requests to the same 1M-row, four-widget dashboard workload completed in 893–1,738 ms, median 1,529 ms. All 24 widget results completed. This tests a short burst on one source, with no production or sustained-throughput claim.
- **Query plan.** MySQL chose a range scan on the status/date composite index for the equivalent filtered SUM, estimated at 2,304 rows. Response sizes stayed small at every scale. The main observed scale effect is the amount of DB work, with per-widget stage attribution still open.
- **Large table navigation.** In a separate 1M-row run with 25 rows per page, sorted page 1 took 115–286 ms, and a near-end page took 360–404 ms. A broad contains search took 228–328 ms. The service issues a count before each page and uses offset pagination. These results make deep navigation and search good candidates for profiling before changing the UX.
- **Export.** The 100K raw-table CSV returned 100,000 rows and 6,182,322 bytes in 637 ms on loopback. Existing report regression also checked five CSV paths beyond 50,000 rows. Slow connections, aborts and the widget’s browser Blob need separate measurements.
- **Process sample.** During a separate run of the first/deep-page/search workload, MySQL used 3.047 CPU-seconds and the API 0.328 CPU-seconds. Before/after working set was 670.0→670.0 MiB for MySQL and 136.3→137.2 MiB for Node. These are endpoint snapshots, not peak memory or a stress-test result.
- **Browser rendering.** One local Chrome Performance sample for the 1M-row page at 720 × 869 px showed 1.47 s LCP for the heading, CLS 0.04 and INP 320 ms. The heading can paint before analytics are ready. INP measures interaction-to-next-paint, so it excludes waiting for the final KPI values. No throttling was applied. Production render and browser heap remain unmeasured.
- **Browser refresh and broad filter.** Chrome Network showed 839 ms for Refresh and 2.86 s for PAID, with 2.8 kB transferred and HTTP 200 each. KPI output moved from $4,859,117.91 to $3,887,287.52, with 17,003 distinct customers in both states, matching direct MySQL calculations. PAID covers 800,000 rows here. For the equivalent status-only SUM, MySQL chose the status/date index and estimated 498,825 rows. This browser filter differs from the much narrower 25 ms status-and-date workload above. The broad filter is a priority for repeated, controlled profiling.

## Prioritized experiments

| Order | Evidence and practical change to test | Measure before and after |
| --- | --- | --- |
| 1 | The batch runs all widget queries together. Each widget resolves dashboard scope, then reloads source fields and relations. First reuse one authorized metadata snapshot per request and combine SELECT work only for compatible results. [Batch](../../server/src/routes/widgets.ts#L118) · [BI metadata](../../server/src/services/biQuery.ts#L394) | Prisma calls per batch, stage durations and cache hit/miss. Golden output must remain equal. |
| 2 | At 1M, a selective indexed workload is substantially faster. Use production-like date/status/dimension usage to choose specific source indexes, with customer approval for changes. [Raw table query](../../server/src/services/query.ts) | MySQL plans and actual rows examined, first/deep-page and filter distributions, correctness for date/time cases. |
| 3 | Offset plus exact counts has a measured near-end cost. Consider cursor pagination for stable table ordering where the UI can support it, or an explicit independent count state. Scope index search behavior to typed fields. | Duplicate/gap tests under concurrent writes, page wait time, index plan and response contract compatibility. |
| 4 | Six page requests fan out to 24 queries, and connection pools queue work. Add measured query timeouts, request budgets and source-level capacity only after stage timing and error-state UX. [Pool](../../server/src/lib/customerMysql.ts#L37) | Saturation, tail latency, disconnect cleanup, healthy-source latency during another source’s stall. |
| 5 | Server CSV stream and browser Blob have different memory behavior. Keep the stream, then compare native download alternatives for table widgets where browser heap grows too far. [CSV service](../../server/src/services/csv.ts) · [Widget CSV](../../client/src/components/bi/TableWidget.tsx) | Exact records, throughput, before/peak/after heap and cancellation in browser and server. |

Cache effectiveness, production-load p95, slow customer DBs, CPU saturation, database query-time attribution, production rendering and multiple concurrent data sources still need targeted measurements. Use the [readiness gates](TRACKER.md#proposed-production-readiness-gates) as candidate thresholds to agree before changing indexes or architecture.
