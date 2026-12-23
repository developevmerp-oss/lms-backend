import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import {
  getZoomSettings,
  testZoomSettings,
  saveZoomSettings,
  deleteZoomSettings,
} from '../controllers/integrationSettings.controller';

const router = Router();

router.use(authenticate, requireAdmin);

router.get('/zoom', getZoomSettings);
router.post('/zoom/test', testZoomSettings);
router.put('/zoom', saveZoomSettings);
router.delete('/zoom', deleteZoomSettings);

export default router;
