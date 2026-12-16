import { Router, Response } from 'express';
import { authenticateToken, getDashboardRowFiltersForUser, requireDashboardAccess, AuthenticatedRequest } from '../middleware/auth.js';
import { getTableRecords, prepareTableRecords } from '../services/query.js';
import { createAuditLog } from '../services/audit.js';
import { sendCsv } from '../services/csv.js';

const router = Router();

// Apply base authentication for all query endpoints
router.use(authenticateToken);

// Query records for a specific model table
router.get('/:dashboardId/:tableName', requireDashboardAccess('detail'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId, tableName } = req.params;
  const { page, limit, search, sortBy, sortOrder } = req.query;

  try {
    const rowFilters = await getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, dashboardId);
    const results = await getTableRecords(dashboardId, tableName, {
      page: page ? parseInt(page as string) : undefined,
      limit: limit ? parseInt(limit as string) : undefined,
      search: search as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as 'ASC' | 'DESC',
      rowFilters
    });

    return res.json(results);
  } catch (error: any) {
    console.error('Fetch table records error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch database records' });
  }
});

// Export records to CSV
router.get('/:dashboardId/:tableName/export', requireDashboardAccess('export', 'detail'), async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { dashboardId, tableName } = req.params;
  const { search, sortBy, sortOrder } = req.query;

  try {
    const rowFilters = await getDashboardRowFiltersForUser(req.user!.id, req.user!.globalRole, dashboardId);
    const query = await prepareTableRecords(dashboardId, tableName, {
      search: search as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as 'ASC' | 'DESC',
      rowFilters
    });
    if (!query?.columns.length) {
      return res.status(400).json({ error: 'No columns available to export' });
    }
    await sendCsv(res, query, `${tableName}_export.csv`, rowCount => createAuditLog(
      req.user!.id,
      'EXPORT_CSV',
      `User ${req.user!.email} exported ${rowCount} records from table '${tableName}' in dashboard ${dashboardId}`,
      req.ip
    ));
  } catch (error: any) {
    console.error('CSV export error:', error);
    return res.status(500).json({ error: error.message || 'Failed to export table records' });
  }
});

export default router;
