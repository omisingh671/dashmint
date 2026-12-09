// Inventory saved visibility and grants using the same rules as the application.
// This reads platform metadata only. Use a read-only platform database account.
if (!process.env.DASHMINT_VISIBILITY_AUDIT_DB) {
  throw new Error('Set DASHMINT_VISIBILITY_AUDIT_DB to the platform metadata database URL.');
}
process.env.DATABASE_URL = process.env.DASHMINT_VISIBILITY_AUDIT_DB;

const { default: prisma } = await import('../../../server/dist/lib/prisma.js');
const { isSensitiveField } = await import('../../../server/dist/services/introspect.js');
const { readDashboardPermissions } = await import('../../../server/dist/middleware/auth.js');

try {
  const sources = await prisma.dataSource.findMany({
    select: {
      id: true, name: true,
      models: {
        where: { isVisible: true },
        select: { name: true, fields: { where: { isVisible: true }, select: { name: true, type: true } } }
      },
      dashboards: {
        select: {
          id: true, name: true,
          assignments: { select: { permissionsJson: true } },
          reports: {
            where: { assignments: { some: {} } },
            select: { id: true, name: true, customSql: true, columnsJson: true, assignments: { select: { canExport: true } } }
          },
          pages: { select: { widgets: { select: { id: true, title: true, queryConfigJson: true } } } }
        }
      }
    },
    orderBy: { name: 'asc' }
  });
  const result = sources.flatMap(source => {
    const visibleSensitiveFields = source.models.flatMap(model => model.fields
      .filter(field => isSensitiveField(field.name, field.type))
      .map(field => `${model.name}.${field.name}`)).sort();
    const sensitive = new Set(visibleSensitiveFields);
    const dashboardGrants = [];
    const reportGrants = [];
    const manualReview = [];
    for (const dashboard of source.dashboards) {
      const readers = dashboard.assignments.map(assignment => readDashboardPermissions(assignment.permissionsJson))
        .filter(permission => permission?.read);
      if (readers.length && sensitive.size) {
        dashboardGrants.push({ id: dashboard.id, name: dashboard.name, read: readers.length, export: readers.filter(permission => permission.export).length });
      }
      for (const report of dashboard.reports) {
        const grant = {
          id: report.id, name: report.name, read: report.assignments.length,
          export: report.assignments.filter(assignment => assignment.canExport).length
        };
        if (report.customSql) {
          manualReview.push({ ...grant, kind: 'SQL report' });
          continue;
        }
        try {
          const columns = JSON.parse(report.columnsJson);
          const fields = [...new Set(columns.map(column => `${column.table}.${column.field}`).filter(field => sensitive.has(field)))];
          if (fields.length) reportGrants.push({ ...grant, fields });
        } catch {
          manualReview.push({ ...grant, kind: 'Unreadable report metadata' });
        }
      }
      if (!readers.length) continue;
      for (const widget of dashboard.pages.flatMap(page => page.widgets)) {
        try {
          if (JSON.parse(widget.queryConfigJson).customSql) {
            manualReview.push({ id: widget.id, name: widget.title, kind: 'SQL widget', dashboardId: dashboard.id, read: readers.length });
          }
        } catch {
          manualReview.push({ id: widget.id, name: widget.title, kind: 'Unreadable widget metadata', dashboardId: dashboard.id });
        }
      }
    }
    if (!sensitive.size && !manualReview.length) return [];
    return [{ id: source.id, name: source.name, visibleSensitiveFields, dashboardGrants, reportGrants, manualReview }];
  });
  console.log(JSON.stringify({ sourcesScanned: sources.length, sourcesForReview: result }, null, 2));
} finally {
  await prisma.$disconnect();
}
