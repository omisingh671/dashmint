import { Response, NextFunction, Request } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { GlobalRole } from '@prisma/client';
import { getSecret } from '../lib/secrets.js';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    globalRole: GlobalRole;
  };
}

export async function authenticateToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.access_token || req.headers.authorization?.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Authentication token is missing' });
  }

  try {
    const decoded = jwt.verify(token, getSecret('JWT_SECRET')) as { userId: string; email: string };
    
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId }
    });

    if (!user) {
      return res.status(401).json({ error: 'User no longer exists' });
    }

    req.user = {
      id: user.id,
      email: user.email,
      globalRole: user.globalRole
    };

    return next();
  } catch (error) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireGlobalRole(roles: GlobalRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthenticated' });
    }

    if (!roles.includes(req.user.globalRole)) {
      return res.status(403).json({ error: 'Forbidden: Insufficient global role permissions' });
    }

    return next();
  };
}

type DashboardAction = 'read' | 'export' | 'detail';

export const rowFilterPolicySchema = z.object({
  table: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_]+$/),
  field: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_]+$/),
  operator: z.enum(['equals', 'notEquals', 'in']),
  value: z.union([z.string().min(1).max(200), z.array(z.string().min(1).max(200)).min(1).max(50)])
}).strict();

export type RowFilterPolicy = z.infer<typeof rowFilterPolicySchema>;

export function readDashboardPermissions(permissionsJson: string): (Record<DashboardAction, boolean> & { rowFilters: RowFilterPolicy[] }) | null {
  try {
    const permissions = JSON.parse(permissionsJson);
    const read = permissions?.read === true;
    const rawFilters = Array.isArray(permissions?.rowFilters) ? permissions.rowFilters : [];
    const rowFilters: RowFilterPolicy[] = [];
    for (const candidate of rawFilters) {
      const parsed = rowFilterPolicySchema.safeParse(candidate);
      if (parsed.success) rowFilters.push(parsed.data);
    }
    return {
      read,
      export: permissions?.export === true,
      detail: read && (!Object.hasOwn(permissions, 'detail') || permissions.detail === true),
      rowFilters
    };
  } catch {
    return null;
  }
}

export async function getDashboardRowFiltersForUser(
  userId: string,
  globalRole: GlobalRole,
  dashboardId: string
): Promise<RowFilterPolicy[]> {
  if (globalRole === GlobalRole.SUPER_ADMIN) return [];
  const assignment = await prisma.dashboardAssignment.findUnique({
    where: { userId_dashboardId: { userId, dashboardId } },
    select: { permissionsJson: true }
  });
  if (!assignment) return [];
  return readDashboardPermissions(assignment.permissionsJson)?.rowFilters ?? [];
}

export function requireDashboardAccess(action: DashboardAction, ...additionalActions: DashboardAction[]) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthenticated' });
    }

    // Attempt to locate dashboardId from request parameters, body, or query
    const dashboardId = req.params.dashboardId || req.body?.dashboardId || req.query.dashboardId;

    if (typeof dashboardId !== 'string' || !dashboardId.trim()) {
      return res.status(400).json({ error: 'dashboardId is required' });
    }

    // SUPER_ADMIN has full access to all dashboards
    if (req.user.globalRole === GlobalRole.SUPER_ADMIN) {
      return next();
    }

    // Check assignments for ADMIN role
    try {
      const assignment = await prisma.dashboardAssignment.findUnique({
        where: {
          userId_dashboardId: { userId: req.user.id, dashboardId }
        }
      });

      if (!assignment) {
        return res.status(403).json({ error: 'Forbidden: You do not have access to this dashboard' });
      }

      const permissions = readDashboardPermissions(assignment.permissionsJson);
      if (!permissions) return res.status(403).json({ error: 'Forbidden: Invalid assignment permissions' });
      const denied = [action, ...additionalActions].find(required => !permissions[required]);
      if (denied) {
        return res.status(403).json({ error: `Forbidden: Dashboard does not permit '${denied}' action` });
      }
      return next();
    } catch (error) {
      console.error('Dashboard permission check failed:', error);
      return res.status(500).json({ error: 'Could not verify dashboard permissions' });
    }
  };
}
