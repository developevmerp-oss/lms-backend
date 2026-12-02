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
  getPostComments,
  replyToSocialComment,
  getMetaFeedEvents,
  editSocialPost,
  deleteSocialPost,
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

// Social Media Publishing, Edit, Delete & Feed
router.post('/publish-post', authenticate, requireAdmin, publishSocialPost);
router.put('/posts/:postId', authenticate, requireAdmin, editSocialPost);
router.delete('/posts/:postId', authenticate, requireAdmin, deleteSocialPost);

// Social Engagement Insights, Live Posts Feed, Comments & Webhook Feed Events
router.get('/insights', authenticate, requireAdmin, getSocialInsights);
router.get('/posts', authenticate, requireAdmin, getSocialFeed);
router.get('/comments', authenticate, requireAdmin, getPostComments);
router.post('/comments/reply', authenticate, requireAdmin, replyToSocialComment);
router.get('/feed-events', authenticate, requireAdmin, getMetaFeedEvents);

// Token Health & Debugging
router.post('/test-connection', authenticate, requireAdmin, testConnection);

export default router;
