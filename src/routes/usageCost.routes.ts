import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import { getUsageMetrics, recordUsage, getIntegrationHealthStatus } from '../controllers/usageCost.controller';

const router = Router();

router.use(authenticate, requireAdmin);

router.get('/summary', getUsageMetrics);
router.get('/integration-status', getIntegrationHealthStatus);
router.post('/record', recordUsage);

export default router;
