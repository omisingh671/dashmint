import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { GlobalRole } from '@prisma/client';

const router = Router();

const createAdminSchema = z.object({
  email: z.string().trim().email('Provide a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters long').max(128)
});

const updateAdminSchema = z.object({
  email: z.string().trim().email('Provide a valid email address').optional(),
  password: z.string().min(8, 'Password must be at least 8 characters long').max(128).optional()
});

// Apply SUPER_ADMIN protection to all admin routes
router.use(authenticateToken);
router.use(requireGlobalRole([GlobalRole.SUPER_ADMIN]));

// List all ADMINs
router.get('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const admins = await prisma.user.findMany({
      where: { globalRole: GlobalRole.ADMIN },
      select: {
        id: true,
        email: true,
        globalRole: true,
        createdAt: true,
        updatedAt: true,
        assignments: {
          select: {
            dashboardId: true,
            dashboard: {
              select: {
                name: true
              }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.json(admins);
  } catch (error) {
    console.error('Fetch admins error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Create new ADMIN
router.post('/', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = createAdminSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid email and password (min 8 chars) are required' });
  }
  const email = parsed.data.email.toLowerCase();
  const { password } = parsed.data;

  try {
    const existing = await prisma.user.findUnique({
      where: { email }
    });

    if (existing) {
      return res.status(400).json({ error: 'User with this email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        globalRole: GlobalRole.ADMIN
      },
      select: {
        id: true,
        email: true,
        globalRole: true,
        createdAt: true
      }
    });

    await createAuditLog(
      req.user!.id,
      'CREATE_ADMIN',
      `Super admin created admin account: ${email}`,
      req.ip
    );

    return res.status(201).json(user);
  } catch (error) {
    console.error('Create admin error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Update ADMIN
router.put('/:id', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;
  const rawBody = req.body && typeof req.body === 'object' ? { ...req.body } : {};
  if (rawBody.password === '') delete rawBody.password;

  const parsed = updateAdminSchema.safeParse(rawBody);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide a valid email or password (min 8 chars)' });
  }
  const email = parsed.data.email?.toLowerCase();
  const { password } = parsed.data;

  try {
    const user = await prisma.user.findUnique({
      where: { id }
    });

    if (!user || user.globalRole !== GlobalRole.ADMIN) {
      return res.status(404).json({ error: 'Admin user not found' });
    }

    const updateData: any = {};
    if (email) {
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing && existing.id !== id) {
        return res.status(400).json({ error: 'Email is already taken by another user' });
      }
      updateData.email = email;
    }

    if (password) {
      updateData.passwordHash = await bcrypt.hash(password, 10);
    }

    const updatedUser = await prisma.user.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        email: true,
        globalRole: true,
        updatedAt: true
      }
    });

    await createAuditLog(
      req.user!.id,
      'UPDATE_ADMIN',
      `Super admin updated admin account: ${updatedUser.email}`,
      req.ip
    );

    return res.json(updatedUser);
  } catch (error) {
    console.error('Update admin error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete ADMIN
router.delete('/:id', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const { id } = req.params;

  try {
    const user = await prisma.user.findUnique({
      where: { id }
    });

    if (!user || user.globalRole !== GlobalRole.ADMIN) {
      return res.status(404).json({ error: 'Admin user not found' });
    }

    await prisma.user.delete({
      where: { id }
    });

    await createAuditLog(
      req.user!.id,
      'DELETE_ADMIN',
      `Super admin deleted admin account: ${user.email}`,
      req.ip
    );

    return res.json({ success: true });
  } catch (error) {
    console.error('Delete admin error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
