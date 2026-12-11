import { Router, Response } from 'express';
import { GlobalRole } from '@prisma/client';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { authenticateToken, requireGlobalRole, AuthenticatedRequest } from '../middleware/auth.js';
import { runAiDashboardPrompt, getStarterPromptsForDashboard } from '../services/aiPrompt.js';
import { resolveConfiguredLlmProvider } from '../services/llmClient.js';

const router = Router();

router.use(authenticateToken, requireGlobalRole([GlobalRole.SUPER_ADMIN]));

// GET /api/ai/status/:dashboardId - Provider availability & external-sharing consent state
router.get('/status/:dashboardId', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const dashboard = await prisma.dashboard.findUnique({
      where: { id: req.params.dashboardId },
      select: { dataSource: { select: { id: true, aiExternalConsent: true } } }
    });
    const configured = resolveConfiguredLlmProvider();
    return res.json({
      providerConfigured: configured?.provider ?? null,
      isExternalProvider: configured?.isExternal ?? false,
      aiExternalConsent: Boolean(dashboard?.dataSource?.aiExternalConsent)
    });
  } catch (error: any) {
    console.error('AI status error:', error);
    return res.status(500).json({ error: 'Failed to load AI status' });
  }
});

// GET /api/ai/suggestions/:dashboardId - Dynamic starter prompts based on dashboard schema
router.get('/suggestions/:dashboardId', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  try {
    const prompts = await getStarterPromptsForDashboard(req.params.dashboardId);
    return res.json({ prompts });
  } catch (error: any) {
    console.error('AI suggestions error:', error);
    return res.status(500).json({ error: 'Failed to generate starter prompts' });
  }
});

// POST /api/ai/prompt - Parse plain-English prompt into a live validated widget preview
router.post('/prompt', async (req: AuthenticatedRequest, res: Response): Promise<any> => {
  const schema = z.object({
    dashboardId: z.string().min(1),
    prompt: z.string().min(2).max(400)
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'dashboardId and a prompt (min 2 chars) are required' });
  }

  try {
    const output = await runAiDashboardPrompt(parsed.data.dashboardId, parsed.data.prompt.trim());
    return res.json(output);
  } catch (error: any) {
    console.error('AI prompt execution error:', error);
    return res.status(400).json({ error: error.message || 'Could not interpret prompt against schema' });
  }
});

export default router;
