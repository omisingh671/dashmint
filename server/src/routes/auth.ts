import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { authenticateToken, AuthenticatedRequest } from '../middleware/auth.js';
import { createAuditLog } from '../services/audit.js';
import { getSecret } from '../lib/secrets.js';

const router = Router();

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCKOUT_MS = 5 * 60 * 1000;
const MAX_LOGIN_FAILURES = 10;
const MAX_TRACKED_ATTEMPT_KEYS = 5000;

interface AttemptRecord {
  failures: number;
  windowStart: number;
  lockedUntil: number;
}

const loginAttempts = new Map<string, AttemptRecord>();

export function resetLoginRateLimiter() {
  loginAttempts.clear();
}

function getAttemptKey(ip: string | undefined, email: string): string {
  return `${ip || 'unknown'}:${email.trim().toLowerCase()}`;
}

function checkLoginRateLimit(key: string, now = Date.now()): { blocked: boolean; retryAfterSec?: number } {
  const rec = loginAttempts.get(key);
  if (!rec) return { blocked: false };
  if (rec.lockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)) };
  }
  if (now - rec.windowStart > LOGIN_WINDOW_MS) {
    loginAttempts.delete(key);
    return { blocked: false };
  }
  return { blocked: false };
}

function recordLoginFailure(key: string, now = Date.now()) {
  if (loginAttempts.size >= MAX_TRACKED_ATTEMPT_KEYS) {
    const oldest = loginAttempts.keys().next().value;
    if (oldest) loginAttempts.delete(oldest);
  }
  const existing = loginAttempts.get(key);
  if (!existing || now - existing.windowStart > LOGIN_WINDOW_MS) {
    loginAttempts.set(key, { failures: 1, windowStart: now, lockedUntil: 0 });
    return;
  }
  const failures = existing.failures + 1;
  loginAttempts.set(key, {
    failures,
    windowStart: existing.windowStart,
    lockedUntil: failures >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCKOUT_MS : 0
  });
}

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Email and password are required').max(255),
  password: z.string().min(1, 'Email and password are required').max(128)
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters long').max(128)
});

router.post('/login', async (req, res): Promise<any> => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Email and password are required' });
  }
  const { email, password } = parsed.data;
  const attemptKey = getAttemptKey(req.ip, email);
  const limit = checkLoginRateLimit(attemptKey);
  if (limit.blocked) {
    res.set('Retry-After', String(limit.retryAfterSec ?? 60));
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${limit.retryAfterSec} second(s).`
    });
  }

  if (process.env.NODE_ENV === 'production' && email.toLowerCase() === 'super@dashmint.com' && password === 'adminpassword') {
    recordLoginFailure(attemptKey);
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email }
    });

    if (!user) {
      recordLoginFailure(attemptKey);
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      recordLoginFailure(attemptKey);
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    loginAttempts.delete(attemptKey);

    const token = jwt.sign(
      { userId: user.id, email: user.email },
      getSecret('JWT_SECRET'),
      { expiresIn: '7d' }
    );

    res.cookie('access_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
    });

    await createAuditLog(user.id, 'USER_LOGIN', `User ${user.email} logged in successfully`, req.ip);

    return res.json({
      user: {
        id: user.id,
        email: user.email,
        globalRole: user.globalRole
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/logout', authenticateToken, async (req: AuthenticatedRequest, res): Promise<any> => {
  if (req.user) {
    await createAuditLog(req.user.id, 'USER_LOGOUT', `User ${req.user.email} logged out`, req.ip);
  }
  res.clearCookie('access_token');
  return res.json({ success: true });
});

router.get('/me', authenticateToken, (req: AuthenticatedRequest, res: any) => {
  return res.json({ user: req.user });
});

router.post('/change-password', authenticateToken, async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide current password and new password (min 8 chars)' });
  }
  const { currentPassword, newPassword } = parsed.data;
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'New password must be different from your current password' });
  }
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const ok = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!ok) return res.status(400).json({ error: 'Current password is incorrect' });

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    await createAuditLog(user.id, 'CHANGE_PASSWORD', `User ${user.email} changed their password`, req.ip);
    return res.json({ success: true });
  } catch (error) {
    console.error('Change password error:', error);
    return res.status(500).json({ error: 'Failed to update password' });
  }
});

export default router;
