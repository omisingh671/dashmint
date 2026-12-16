import { Router, Response } from 'express';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { GlobalRole, Prisma } from '@prisma/client';
import { sendCsv } from '../services/csv.js';

const router = Router();

router.use(authenticateToken);
router.use(requireGlobalRole([GlobalRole.SUPER_ADMIN]));

function parseDateBound(raw: unknown, endOfDay: boolean): Date | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}${endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`
    : trimmed;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function buildAuditWhere(searchStr: string, actionFilter: string, fromDate?: Date, toDate?: Date): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  if (actionFilter && actionFilter !== 'ALL') {
    where.action = actionFilter;
  }
  if (fromDate || toDate) {
    where.createdAt = {
      ...(fromDate ? { gte: fromDate } : {}),
      ...(toDate ? { lte: toDate } : {})
    };
  }
  if (searchStr) {
    where.OR = [
      { action: { contains: searchStr } },
      { details: { contains: searchStr } },
      { ipAddress: { contains: searchStr } },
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
  const { page, limit, search, action, from, to } = req.query;
  const pageNum = Math.max(1, parseInt((page as string) || '1', 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt((limit as string) || '10', 10) || 10));
  const skip = (pageNum - 1) * limitNum;
  const searchStr = typeof search === 'string' ? search.trim() : '';
  const actionFilter = typeof action === 'string' ? action.trim() : '';
  const fromDate = parseDateBound(from, false);
  const toDate = parseDateBound(to, true);

  try {
    const where = buildAuditWhere(searchStr, actionFilter, fromDate, toDate);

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
  const fromDate = parseDateBound(req.query.from, false);
  const toDate = parseDateBound(req.query.to, true);

  try {
    const where = buildAuditWhere(searchStr, actionFilter, fromDate, toDate);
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
