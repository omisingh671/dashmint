# Local audit fixtures and runner

Use a fresh, private MySQL 8 instance bound to loopback. The audit creates and mutates synthetic sources and accounts. Choose a separate MySQL port and an isolated Dashmint API with a disposable platform schema, fresh local secrets and the matching localhost browser origin. This audit used MySQL port 13389, API port 15084 and UI port 13084.

## Fixture setup

1. Create a disposable platform database, point the test API at it and run the existing Prisma setup and demo seed from the server workspace. For the original report regression suite use the fixture platform name dashmint_review_platform, which the suite checks explicitly.
2. Load [fixtures.sql](fixtures.sql) once. This creates dashmint_audit_customer with sales, finance, inventory, HR, marketing and operations tables. Load [scale.sql](scale.sql) once to add the four sized event tables and print insert durations.
3. Grant the app an account with SELECT and SHOW VIEW on the fixture schema. The runner uses the project’s existing isolated regression reader, dashmint_reader, with the disposable fixture password recorded in the runner. Do not reuse these credentials outside synthetic environments.
4. Run [oracle.sql](oracle.sql) directly in MySQL if desired. The audit runner executes it and checks all results against [expected.json](expected.json) before running app queries. For example, paid orders are 100.01 + 50.02 + 0.00 + 100.01 = 250.04, units on hand are 90 + 40 = 130, and conversion is (3 + 20)/(10 + 100) = .20909091. SQL handles exact money and IDs without passing those values through floating-point arithmetic.
5. Use the repository root with already installed project dependencies.
6. Before starting the disposable API, supply the restricted SQL fixture profiles with `$env:DASHMINT_RESTRICTED_SQL_SOURCES = node server/test/restricted-sql-fixture.mjs 13389`, substituting the isolated MySQL port. Set `DASHMINT_AUDIT_PLATFORM_DB` to the disposable operator connection URL for `dashmint_audit_platform` or `dashmint_review_platform`. The audit scripts create approved test views and account grants on that same private instance. The report workflow suite provisions its own equivalent approved views and grants from the bundled fixture.

```powershell
$env:DASHMINT_AUDIT_API = 'http://127.0.0.1:15084'
$env:DASHMINT_AUDIT_MYSQL_PORT = '13389'
node docs/audit/qa/run.mjs
# Fail the run on any mismatch
node docs/audit/qa/run.mjs --strict
```

The default command records failures and still returns the complete evidence JSON. Use strict mode when a mismatch must fail the command. Setup and unexpected HTTP failures abort. Run against a disposable instance because the audit intentionally places invalid metadata and widget definitions in synthetic objects. The suite never changes source code, deployment settings or platform credentials.

Run the initial quantitative audit before the lifecycle suite so the table count and scale fixture match the primary baseline. The lifecycle suite also requires the bundled ecommerce fixture in the same disposable MySQL instance and read access for dashmint_reader. It connects to the local fixture as the disposable database operator to change a synthetic table and cleans it up in a finally block. It creates and removes synthetic sources, dashboard, report and recipient. Discard the test instance after use.

```powershell
node docs/audit/qa/lifecycle.mjs
# Fail the run on any mismatch
node docs/audit/qa/lifecycle.mjs --strict
```

Run the wizard connection contract against the same disposable instance:

```powershell
node --test docs/audit/qa/connections.mjs
```

The connection test creates two uniquely named synthetic schemas, grants the existing fixture reader access, and removes its fixtures after the run. It also opens a loopback listener that delays the MySQL handshake for the timeout and cancellation cases.

## Review visibility and existing grants

Build the server and use an approved read-only account for the platform metadata database. Supply the connection URL to the process as `DASHMINT_VISIBILITY_AUDIT_DB` through the environment’s credential mechanism.

```powershell
npm run build --workspace=server
node docs/audit/qa/sensitive-access.mjs
```

The inventory lists currently visible fields that match the application's sensitivity rules, dashboard and report read/export counts, and authored SQL assets that need manual review. It accesses platform metadata only and leaves visibility and grants unchanged. It omits recipient identities and SQL text from output. Keep the resulting inventory within the approved review environment. Review flagged items with the data owner before changing existing visibility or access.

## Fixture notes

- The fixture intentionally has an exact zero, a missing amount, a repeated external order reference, two customers with the same person label, multiple child lines, payment/finance statuses, exact decimals, adjacent large IDs, fractional date boundaries and quoted multiline operations notes.
- [Existing report integration tests](../../../server/test/report-workflows.test.mjs) use the bundled ecommerce fixture separately. Load the bundled fixture and grant the same disposable reader access before running that suite. See its package script and environment settings.
- Add a new literal expectation and independent SQL or Python calculation for each new analytical feature. Use the [release test matrix](../BI_VALIDATION.md#release-test-matrix) to track failures and scope separately from fixture startup or deployment blockers.
