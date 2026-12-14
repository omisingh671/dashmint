import prisma from '../lib/prisma.js';
import { detectDataSourceSchemaDrift } from './introspect.js';

export async function runScheduledDriftSweep() {
  const sources = await prisma.dataSource.findMany({
    select: { id: true, name: true }
  });

  const results: Array<{ id: string; name: string; hasDrift: boolean; affectedCount: number; error?: string }> = [];
  for (const ds of sources) {
    try {
      const report = await detectDataSourceSchemaDrift(ds.id);
      if (report.hasDrift || report.affectedWidgets.length > 0) {
        await prisma.auditLog.create({
          data: {
            action: 'SCHEMA_DRIFT_DETECTED',
            details: `Drift on '${ds.name}': +${report.addedTables.length} tables, -${report.missingTables.length} tables, +${report.addedColumns.length} cols, -${report.missingColumns.length} cols (${report.affectedWidgets.length} affected widgets)`
          }
        });
      }
      results.push({
        id: ds.id,
        name: ds.name,
        hasDrift: report.hasDrift,
        affectedCount: report.affectedWidgets.length
      });
    } catch (err) {
      results.push({
        id: ds.id,
        name: ds.name,
        hasDrift: false,
        affectedCount: 0,
        error: err instanceof Error ? err.message : 'Drift check failed'
      });
    }
  }
  return results;
}

export function startScheduledDriftMonitor(): NodeJS.Timeout | null {
  const rawHours = Number(process.env.SCHEMA_DRIFT_CRON_HOURS || '0');
  if (!Number.isFinite(rawHours) || rawHours <= 0) return null;

  const intervalMs = Math.max(1, rawHours) * 60 * 60 * 1000;
  const timer = setInterval(() => {
    void runScheduledDriftSweep().catch(err => {
      console.error('Scheduled schema drift sweep error:', err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
