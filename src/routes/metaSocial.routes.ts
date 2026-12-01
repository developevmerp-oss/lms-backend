import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import {
  verifyMetaWebhook,
  handleMetaWebhook,
  getAccountConnections,
  saveAccountConnection,
  deleteAccountConnection,
  getManagedPages,
  publishSocialPost,
  getSocialInsights,
  getSocialFeed,
  testConnection,
  getConnectionPreflight,
} from '../controllers/metaSocial.controller';

const router = Router();

// Public Webhook Endpoints for Meta Graph API / Lead Ads
router.get('/webhook', verifyMetaWebhook);
router.post('/webhook', handleMetaWebhook);

// Protected Admin Endpoints for Social Connections
router.get('/connections', authenticate, requireAdmin, getAccountConnections);
router.post('/connections', authenticate, requireAdmin, saveAccountConnection);
router.delete('/connections/:id', authenticate, requireAdmin, deleteAccountConnection);

// Connection Preflight & Environment Audit (Admin Only, No Secrets Exposed)
router.get('/preflight', authenticate, requireAdmin, getConnectionPreflight);

// Managed Pages & Instagram Accounts discovery
router.get('/pages', authenticate, requireAdmin, getManagedPages);

// Social Media Publishing (Facebook Page / Instagram Business)
router.post('/publish-post', authenticate, requireAdmin, publishSocialPost);

// Social Engagement Insights & Live Posts Feed
router.get('/insights', authenticate, requireAdmin, getSocialInsights);
router.get('/posts', authenticate, requireAdmin, getSocialFeed);

// Token Health & Debugging
router.post('/test-connection', authenticate, requireAdmin, testConnection);

export default router;
