# BI-05 restricted SQL rollout

Custom SQL uses a separate MySQL identity bound to the dashboard's existing data source ID, host, port, schema, and TLS setting. The account needs direct `SELECT` on each approved reporting view and no broader privileges or active roles. DashMint verifies the grants, view types, ordered output columns and current DashMint catalog visibility before using the connection. SQL preview, saved report and widget execution, and CSV all require this policy. Structured queries retain their existing connection and catalog checks.

## Prepare the reporting view and credentials

1. Have the source owner review [the IFACET enrollment view](sql/ifacet-enrollment-v1.sql). Create it on the writable source under a maintained definer with the underlying column permissions needed by the view. Verify that the view and its owner are available on the read replica. The view exposes monthly counts and a separate total, with the grouping key confined to its definition.
2. Provision a distinct read-only MySQL login for the replica. Grant it `SELECT` on `dashmint_enrollment_v1` in the linked schema. The operator running reconciliation also needs access to both the audited legacy inputs and the candidate view to compare them in a single snapshot. Maintain the view at its versioned name. Review semantic changes under a new version before approving them.
3. Supply `DASHMINT_RESTRICTED_SQL_SOURCES` to the server process through the deployment's existing secret mechanism. Use the exact linked source ID and connection location. The following shows the value's shape with placeholders.

```json
{
  "11111111-1111-4111-8111-111111111111": {
    "host": "replica.example.test",
    "port": 3306,
    "database": "example_source",
    "sslEnabled": true,
    "username": "approved_reporting_reader",
    "password": "REPLACE_THROUGH_SECRET_MECHANISM",
    "views": {
      "dashmint_enrollment_v1": ["summary_kind", "month", "month_key", "enrollment_count"]
    }
  }
}
```

Sources with saved SQL also need a reviewed profile before enabling this version of the server. Review the definition, grant scope and output of every view included in a profile. SQL execution requires the restricted profile even for Super Admin previews.

## Reconcile before updating saved definitions

From `server/`, build and run the comparison with the approved profile and the intended platform metadata connection.

```powershell
npm run build
node ../docs/audit/sql/ifacet-enrollment.mjs
```

The checker matches the named dashboard, reports and widgets across its pages and verifies all four original SQL digests. The local sample keeps its two charts on **Enrollment SQL (source approval pending)**. For each distinct query the checker compares the original and replacement columns and rows in one read-only source snapshot and checks the result against the restricted identity. It prints a status for each asset and exits unsuccessfully on drift, mismatches or an unavailable approved connection. It leaves definitions and assignments intact.

After all four statuses are `reconciled`, the approved cutover updates only the report `customSql` and the widget `queryConfigJson.customSql` values shown in [the replacement module](sql/ifacet-enrollment.mjs). Preserve report IDs, dashboard and page IDs, widget IDs, output aliases, formatting and assignment rows. Verify the two report queries and CSVs, the two chart results and their CSVs, and the applicable role grants immediately after cutover.

| Asset | Replacement |
| --- | --- |
| Total Unique Enrollments report | `totalSql`, preserving the fixed FY 2026–27 timestamp bounds |
| Monthly Enrollment Trend report | `monthlySql`, preserving the rolling April-to-March window |
| Monthly Enrollment Trend widget | `monthlySql` |
| Monthly Enrollment Trend - FY 2026-27 widget | `monthlySql`, preserving the existing rolling SQL beneath the static title |

If the source changes while comparing identities, the check can report a difference. Reconcile at a stable replica checkpoint and review any repeatable difference with the data owner. Keep the existing definitions in place while the approved view, connection or live comparison is pending. The local IFACET preflight stopped before querying the replica because its approved SQL profile was absent.
