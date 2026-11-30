import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import { getAdsPerformance, createCampaignDraft } from '../controllers/adsReporting.controller';

const router = Router();

router.use(authenticate, requireAdmin);

router.get('/performance', getAdsPerformance);
router.post('/campaigns/draft', createCampaignDraft);

export default router;
