import { Router, Response } from 'express';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { GlobalRole } from '@prisma/client';
import { sendCsv } from '../services/csv.js';

const router = Router();

router.use(authenticateToken);
router.use(requireGlobalRole([GlobalRole.SUPER_ADMIN]));

function buildAuditWhere(searchStr: string, actionFilter: string) {
  const where: any = {};
  if (actionFilter && actionFilter !== 'ALL') {
    where.action = actionFilter;
  }
  if (searchStr) {
    where.OR = [
      { action: { contains: searchStr } },
      { details: { contains: searchStr } },
      {
        user: {
          email: { contains: searchStr }
        }
      }
    ];
  }
  return where;
}

router.get('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { page, limit, search, action } = req.query;
  const pageNum = Math.max(1, parseInt(page as string || '1'));
  const limitNum = Math.max(1, parseInt(limit as string || '10'));
  const skip = (pageNum - 1) * limitNum;
  const searchStr = typeof search === 'string' ? search.trim() : '';
  const actionFilter = typeof action === 'string' ? action.trim() : '';

  try {
    const where = buildAuditWhere(searchStr, actionFilter);

    const [totalCount, logs, distinctActions] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        include: {
          user: {
            select: {
              email: true,
              globalRole: true
            }
          }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum
      }),
      prisma.auditLog.findMany({
        distinct: ['action'],
        select: { action: true },
        orderBy: { action: 'asc' }
      })
    ]);

    return res.json({
      data: logs,
      totalCount,
      actions: distinctActions.map(a => a.action)
    });
  } catch (error) {
    console.error('Fetch audit logs error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/export', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const searchStr = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';

  try {
    const where = buildAuditWhere(searchStr, actionFilter);
    const logs = await prisma.auditLog.findMany({
      where,
      include: {
        user: {
          select: {
            email: true,
            globalRole: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: 5000
    });

    await sendCsv(
      res,
      {
        columns: [
          { name: 'createdAt', displayName: 'Timestamp' },
          { name: 'action', displayName: 'Action' },
          { name: 'actor', displayName: 'Actor' },
          { name: 'details', displayName: 'Details' },
          { name: 'ipAddress', displayName: 'IP Address' }
        ],
        rows: logs.map(l => ({
          createdAt: l.createdAt,
          action: l.action,
          actor: l.user?.email || 'System',
          details: l.details,
          ipAddress: l.ipAddress || ''
        }))
      },
      'dashmint_audit_logs.csv',
      async () => {}
    );
  } catch (error) {
    console.error('Export audit logs error:', error);
    return res.status(500).json({ error: 'Failed to export audit logs' });
  }
});

export default router;
