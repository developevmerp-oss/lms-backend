import { Router, Response } from 'express';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth.middleware';
import { processAdminQuery } from '../services/aiAdminAssistant.service';
import { fetchSystemSnapshot } from '../services/aiAdminAnalytics';

const router = Router();

// Protect ALL assistant endpoints with strict Admin JWT authentication
router.use(authenticate, requireAdmin);

/**
 * POST /api/admin/assistant/chat
 * Primary natural language analytical endpoint for the Admin Assistant
 */
router.post('/chat', async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { query, agent = 'general' } = req.body;

    if (!query || typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({
        success: false,
        message: 'A valid question string is required in the query field.',
      });
    }

    const adminUser = {
      id: req.user!.id,
      role: req.user!.role,
    };

    const result = await processAdminQuery(query, adminUser, agent);
    return res.status(200).json(result);
  } catch (error: any) {
    console.error('[AI Admin Assistant Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to process admin query',
      error: error?.message || 'Internal server error',
    });
  }
});

/**
 * GET /api/admin/assistant/quick-stats
 * Returns instant high-level metric cards for the Assistant top ribbon
 */
router.get('/quick-stats', async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const snapshot = await fetchSystemSnapshot('thisMonth');
    return res.status(200).json({
      success: true,
      data: {
        totalStudents: snapshot.students.totalStudents,
        newStudentsThisMonth: snapshot.students.newRegistrationsInRange,
        activeStudents: snapshot.students.activeStudents,
        verifiedRevenueThisMonth: snapshot.revenue.totalVerifiedRevenue,
        pendingPaymentsCount: snapshot.revenue.pendingTransactionsCount,
        pendingSubmissionsCount: snapshot.submissions.pendingSubmissions,
        publishedCoursesCount: snapshot.courses.publishedCourses,
        totalWebinarLeads: snapshot.webinar.totalLeads,
        generatedAtIST: snapshot.generatedAtIST,
      },
    });
  } catch (error: any) {
    console.error('[AI Admin Assistant QuickStats Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch quick stats',
      error: error?.message,
    });
  }
});

export default router;
