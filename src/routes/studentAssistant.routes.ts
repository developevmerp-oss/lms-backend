import { Router, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import {
  processStudentQuery,
  fetchStudentAuthorizedContext,
  RESIN_TROUBLESHOOTING_DATABASE,
} from '../services/aiStudentTutor.service';

const router = Router();

// Protect ALL student assistant endpoints with JWT authentication
router.use(authenticate);

/**
 * POST /api/student/assistant/chat
 * Primary interactive learning mentor endpoint for authenticated students
 */
router.post('/chat', async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { query, courseId } = req.body;

    if (!query || typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({
        success: false,
        message: 'A valid question is required in the query field.',
      });
    }

    const studentId = req.user!.id;
    const result = await processStudentQuery(query, studentId, courseId);
    return res.status(200).json(result);
  } catch (error: any) {
    console.error('[AI Student Assistant Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to process student query',
      error: error?.message || 'Internal server error',
    });
  }
});

/**
 * GET /api/student/assistant/context
 * Returns student profile, enrolled courses, and pending assignments count for the Assistant UI
 */
router.get('/context', async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user!.id;
    const context = await fetchStudentAuthorizedContext(studentId);

    return res.status(200).json({
      success: true,
      data: context,
    });
  } catch (error: any) {
    console.error('[AI Student Assistant Context Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch student learning context',
      error: error?.message || 'Internal server error',
    });
  }
});

/**
 * GET /api/student/assistant/troubleshooting-topics
 * Returns curated resin troubleshooting categories and common student questions
 */
router.get('/troubleshooting-topics', (_req: AuthRequest, res: Response): any => {
  const topics = RESIN_TROUBLESHOOTING_DATABASE.map((t) => ({
    topic: t.topic,
    problem: t.problem,
    hinglishSummary: t.hinglishSummary,
    suggestedQuestions: t.suggestedQuestions,
  }));

  return res.status(200).json({
    success: true,
    data: topics,
  });
});

export default router;
