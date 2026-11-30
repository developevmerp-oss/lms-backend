import { Router } from 'express';
import { verifyWebhook, handleWebhook } from '../controllers/whatsAppWebhook.controller';
import { publicWebOptIn } from '../controllers/whatsAppConsent.controller';
import {
  adminOverrideConsent,
  adminCancelQueueItem,
  adminForceResolve,
  adminPlaceHold,
  adminReleaseHold,
  adminGetQueue,
} from '../controllers/whatsAppAdmin.controller';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';

const router = Router();

// ── Webhook Endpoints (Public for Meta Graph API) ──
router.get('/webhook', verifyWebhook);
router.post('/webhook', handleWebhook);

// ── Public User Opt-In Endpoint ──
router.post('/consent/opt-in', publicWebOptIn);

// ── Admin Protected Endpoints ──
router.post('/admin/consent/override', authenticate, requireAdmin, adminOverrideConsent);
router.post('/admin/queue/cancel', authenticate, requireAdmin, adminCancelQueueItem);
router.post('/admin/queue/resolve', authenticate, requireAdmin, adminForceResolve);
router.post('/admin/legal-hold/place', authenticate, requireAdmin, adminPlaceHold);
router.post('/admin/legal-hold/release', authenticate, requireAdmin, adminReleaseHold);
router.get('/admin/queue', authenticate, requireAdmin, adminGetQueue);

export default router;
