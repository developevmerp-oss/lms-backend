import { Request, Response } from 'express';
import db from '../models';
import { AuthRequest } from '../middleware/auth.middleware';
import {
  fetchMetaLeadDetails,
  ingestMetaLead,
  fetchConnectedPages,
  publishFacebookPost,
  publishInstagramPost,
  fetchSocialInsights,
  fetchSocialPostsFeed,
  testMetaToken,
  resolveInstagramBusinessAccountId,
  fetchPostComments,
  replyToPostComment,
  recordMetaFeedWebhookEvent,
  getRecentMetaFeedEvents,
  updateFacebookPost,
  updateInstagramPostComments,
  deleteFacebookPost,
  deleteInstagramPost,
} from '../services/metaSocial.service';
import { encryptSecret, decryptSecret, isEncrypted } from '../utils/crypto.util';
import { verifyMetaWebhookSignature } from '../utils/whatsAppCanonical.util';
import { META_API_VERSIONS } from '../config/metaApiVersions';
import { logUsageEvent } from '../services/usageCost.service';

function trackMetaSocialUsage(eventType: string, metadata?: any): void {
  logUsageEvent({
    integrationName: 'meta_social',
    eventType,
    unitsUsed: 1,
    costInr: 0,
    metadata,
  }).catch(() => {});
}

function resolveDecryptedToken(stored?: string | null): string {
  if (!stored) return '';
  if (isEncrypted(stored)) {
    try {
      return decryptSecret(stored);
    } catch (_) {
      return '';
    }
  }
  return stored;
}

/**
 * GET /api/meta-social/webhook
 * Handles Meta webhook hub challenge verification using META_WEBHOOK_VERIFY_TOKEN
 */
export const verifyMetaWebhook = (req: Request, res: Response): any => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const expectedToken = process.env.META_WEBHOOK_VERIFY_TOKEN;

  if (!expectedToken) {
    console.warn('[Meta Webhook] META_WEBHOOK_VERIFY_TOKEN is not configured in environment.');
    return res.status(500).json({ error: 'VERIFY_TOKEN_NOT_CONFIGURED' });
  }

  if (mode === 'subscribe' && token === expectedToken) {
    console.log('[Meta Webhook] Challenge verified successfully.');
    return res.status(200).send(challenge);
  }

  console.warn('[Meta Webhook] Verification token mismatch or invalid mode.');
  return res.sendStatus(403);
};

/**
 * POST /api/meta-social/webhook
 * Receives real-time Lead Ads and page updates from Meta
 */
export const handleMetaWebhook = async (req: Request, res: Response): Promise<any> => {
  try {
    const appSecret = process.env.META_APP_SECRET;
    const signature = req.headers['x-hub-signature-256'] as string | undefined;

    // Strict HMAC signature verification using unmodified raw request body
    if (appSecret) {
      if (!signature) {
        console.warn('[Meta Webhook] Missing x-hub-signature-256 header.');
        return res.status(401).json({ error: 'MISSING_SIGNATURE' });
      }
      const rawBody = (req as any).rawBody || JSON.stringify(req.body);
      const isValid = verifyMetaWebhookSignature(rawBody, signature, appSecret);
      if (!isValid) {
        console.warn('[Meta Webhook] Signature verification failed.');
        return res.status(401).json({ error: 'INVALID_SIGNATURE' });
      }
    }

    const body = req.body;

    // Immediately return 200 OK to Meta to avoid webhook timeout/deactivation
    res.status(200).send('EVENT_RECEIVED');

    if (body.object === 'page') {
      const entries = body.entry || [];

      for (const entry of entries) {
        const pageId = entry.id;
        const changes = entry.changes || [];

        for (const change of changes) {
          if (change.field === 'leadgen') {
            const leadgenId = change.value?.leadgen_id;
            const formId = change.value?.form_id;

            if (leadgenId) {
              console.log(`[Meta Webhook] Ingesting leadgen_id: ${leadgenId} for page: ${pageId}`);

              // Look up page access token from SocialAccountConnections
              const connection = await db.SocialAccountConnection.findOne({
                where: { accountId: pageId, status: 'ACTIVE' },
              });

              const resolvedToken = resolveDecryptedToken(connection?.pageAccessTokenEncrypted);
              const token =
                resolvedToken ||
                process.env.META_PAGE_ACCESS_TOKEN ||
                process.env.META_SYSTEM_USER_TOKEN ||
                process.env.WHATSAPP_ACCESS_TOKEN ||
                '';

              let leadDetails = token ? await fetchMetaLeadDetails(leadgenId, token) : null;
              if (!leadDetails) {
                console.warn(
                  `[Meta Webhook] ${token ? 'Graph API lead fetch returned empty' : 'No access token configured'} for Page ID ${pageId}. Ingesting lead stub with leadgen_id.`
                );
                leadDetails = {
                  id: leadgenId,
                  created_time: new Date().toISOString(),
                  form_id: formId,
                  field_data: [],
                };
              }
              await ingestMetaLead(leadDetails, pageId);
            }
          } else if (change.field === 'feed' && change.value) {
            await recordMetaFeedWebhookEvent(pageId, change.value);
          }
        }
      }
    }
  } catch (error: any) {
    console.error('[Meta Webhook Handler Error]:', error?.message);
  }
};

/**
 * GET /api/meta-social/connections
 * Lists connected Facebook & Instagram accounts
 */
export const getAccountConnections = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const connections = await db.SocialAccountConnection.findAll({
      order: [['createdAt', 'DESC']],
      attributes: { exclude: ['pageAccessTokenEncrypted'] },
    });
    return res.status(200).json({ success: true, data: connections });
  } catch (error: any) {
    console.error('[Meta Social Connections Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/meta-social/connections
 * Saves or updates a social account connection (encrypting access tokens)
 */
export const saveAccountConnection = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const {
      platform,
      accountId,
      accountName,
      accessToken,
      tokenExpiresAt,
      permissions,
      metadata,
    } = req.body;

    if (!platform || !accountId) {
      return res.status(400).json({ success: false, message: 'Platform and accountId are required.' });
    }

    let pageAccessTokenEncrypted: string | null = null;
    if (accessToken) {
      try {
        pageAccessTokenEncrypted = encryptSecret(accessToken);
      } catch (_) {
        pageAccessTokenEncrypted = accessToken; // Fallback if ENCRYPTION_KEY missing in dev
      }
    }

    const [connection, created] = await db.SocialAccountConnection.findOrCreate({
      where: { platform, accountId },
      defaults: {
        platform,
        accountId,
        accountName: accountName || 'Connected Social Account',
        pageAccessTokenEncrypted,
        tokenExpiresAt: tokenExpiresAt ? new Date(tokenExpiresAt) : null,
        status: 'ACTIVE',
        permissions: permissions || [],
        metadata: metadata || {},
      },
    });

    if (!created) {
      await connection.update({
        accountName: accountName || connection.accountName,
        pageAccessTokenEncrypted: pageAccessTokenEncrypted || connection.pageAccessTokenEncrypted,
        tokenExpiresAt: tokenExpiresAt ? new Date(tokenExpiresAt) : connection.tokenExpiresAt,
        status: 'ACTIVE',
        permissions: permissions || connection.permissions,
        metadata: metadata || connection.metadata,
      });
    }

    return res.status(200).json({
      success: true,
      message: `Account connection ${created ? 'created' : 'updated'} successfully.`,
      data: {
        id: connection.id,
        platform: connection.platform,
        accountId: connection.accountId,
        accountName: connection.accountName,
        status: connection.status,
      },
    });
  } catch (error: any) {
    console.error('[Save Social Connection Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * DELETE /api/meta-social/connections/:id
 * Disconnects / removes a social connection
 */
export const deleteAccountConnection = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const connection = await db.SocialAccountConnection.findByPk(id);
    if (!connection) {
      return res.status(404).json({ success: false, message: 'Connection not found' });
    }
    await connection.destroy();
    return res.status(200).json({ success: true, message: 'Social account disconnected successfully.' });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/meta-social/pages
 * Lists Pages and linked Instagram accounts discovered via Meta Graph API
 */
export const getManagedPages = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const token =
      process.env.META_SYSTEM_USER_TOKEN ||
      process.env.META_PAGE_ACCESS_TOKEN ||
      process.env.WHATSAPP_ACCESS_TOKEN ||
      '';

    if (!token) {
      return res.status(200).json({
        success: true,
        data: [],
        connected: false,
        message: 'No Meta token configured. Please configure META_SYSTEM_USER_TOKEN in backend environment.',
      });
    }

    const pages = await fetchConnectedPages(token);
    return res.status(200).json({ success: true, connected: true, data: pages });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

async function resolveSocialCredentials(
  connectionId?: string,
  explicitPageId?: string
): Promise<{
  pageAccessToken: string;
  accountId: string;
  igUserId: string;
}> {
  let pageAccessToken = '';
  let accountId = '';
  let igUserId = '';

  if (connectionId) {
    const conn = await db.SocialAccountConnection.findByPk(String(connectionId));
    if (conn) {
      accountId = conn.accountId;
      pageAccessToken = resolveDecryptedToken(conn.pageAccessTokenEncrypted);
      igUserId = conn.metadata?.instagram_business_account?.id || '';
    }
  }

  // Match explicit Page ID from SocialAccountConnections or live /me/accounts discovery
  if (!pageAccessToken && explicitPageId) {
    const connByPage = await db.SocialAccountConnection.findOne({
      where: { accountId: String(explicitPageId), status: 'ACTIVE' },
    });
    if (connByPage) {
      accountId = connByPage.accountId;
      pageAccessToken = resolveDecryptedToken(connByPage.pageAccessTokenEncrypted);
      igUserId = connByPage.metadata?.instagram_business_account?.id || '';
    }
    if (!pageAccessToken) {
      const sysToken = process.env.META_SYSTEM_USER_TOKEN || process.env.META_PAGE_ACCESS_TOKEN || '';
      if (sysToken) {
        const discovered = await fetchConnectedPages(sysToken);
        const match = discovered.find((p: any) => String(p.id) === String(explicitPageId));
        if (match) {
          accountId = match.id;
          pageAccessToken = match.access_token || sysToken;
          igUserId = match.instagram_business_account?.id || '';
        }
      }
    }
  }

  // Fallback to environment tokens when no explicit DB connection is used
  if (!pageAccessToken) {
    pageAccessToken = process.env.META_PAGE_ACCESS_TOKEN || process.env.META_SYSTEM_USER_TOKEN || '';
    accountId = explicitPageId || process.env.META_PAGE_ID || '';
  }

  // Fallback to most recently saved ACTIVE SocialAccountConnection if env Page/token is unset
  if (!pageAccessToken || !accountId) {
    const latestConn = await db.SocialAccountConnection.findOne({
      where: { status: 'ACTIVE' },
      order: [['updatedAt', 'DESC']],
    });
    if (latestConn) {
      accountId = accountId || latestConn.accountId;
      pageAccessToken = pageAccessToken || resolveDecryptedToken(latestConn.pageAccessTokenEncrypted);
      igUserId = igUserId || latestConn.metadata?.instagram_business_account?.id || '';
    }
  }

  if (!igUserId && accountId && pageAccessToken) {
    igUserId = await resolveInstagramBusinessAccountId(accountId, pageAccessToken);
  }

  return { pageAccessToken, accountId, igUserId };
}

/**
 * POST /api/meta-social/publish-post
 * Publishes content to Facebook Page and/or Instagram Business
 */
export const publishSocialPost = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { targetPlatform, connectionId, pageId, message, link, imageUrl } = req.body;

    if (!message || !targetPlatform) {
      return res.status(400).json({ success: false, message: 'Message and targetPlatform are required.' });
    }

    const { pageAccessToken, accountId, igUserId } = await resolveSocialCredentials(connectionId, pageId);

    if (!pageAccessToken || !accountId) {
      return res.status(400).json({
        success: false,
        isDraftOnly: true,
        message: 'Social publishing requires an active Page Access Token. Draft generated safely without publishing.',
        draft: { targetPlatform, message, link, imageUrl, createdAt: new Date().toISOString() },
      });
    }

    if (targetPlatform === 'FACEBOOK_PAGE') {
      const result = await publishFacebookPost(accountId, pageAccessToken, { message, link, imageUrl });
      if (!result.success) {
        return res.status(502).json(result);
      }
      trackMetaSocialUsage('facebook_post_published', { postId: result.postId });
      return res.status(200).json({ success: true, message: 'Published to Facebook Page successfully!', postId: result.postId });
    } else if (targetPlatform === 'INSTAGRAM_BUSINESS') {
      if (!imageUrl) {
        return res.status(400).json({ success: false, message: 'Instagram posts require an image URL.' });
      }
      if (!igUserId) {
        return res.status(400).json({
          success: false,
          message:
            'No Instagram Business Account is linked to this Facebook Page. Link your Instagram Business profile or set META_INSTAGRAM_BUSINESS_ACCOUNT_ID.',
        });
      }
      const result = await publishInstagramPost(igUserId, pageAccessToken, { caption: message, imageUrl });
      if (!result.success) {
        return res.status(502).json(result);
      }
      trackMetaSocialUsage('instagram_post_published', { postId: result.postId, username: result.username });
      const handle = result.username ? ` (@${result.username})` : '';
      return res.status(200).json({
        success: true,
        message: `Published to Instagram Business${handle} successfully!${result.permalink ? ` View: ${result.permalink}` : ''}`,
        postId: result.postId,
        permalink: result.permalink,
        username: result.username,
      });
    }

    return res.status(400).json({ success: false, message: 'Unsupported target platform.' });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/meta-social/insights
 * Returns social engagement metrics
 */
export const getSocialInsights = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { connectionId, pageId } = req.query;
    const { pageAccessToken, accountId, igUserId } = await resolveSocialCredentials(
      connectionId ? String(connectionId) : undefined,
      pageId ? String(pageId) : undefined
    );

    if (!pageAccessToken || !accountId) {
      return res.status(200).json({
        success: true,
        isConfigured: false,
        message: 'Meta credentials not configured. Configure META_PAGE_ID and META_PAGE_ACCESS_TOKEN for live insights.',
      });
    }

    const insights = await fetchSocialInsights(accountId, pageAccessToken, igUserId);
    return res.status(200).json({ success: true, isConfigured: true, data: insights });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/meta-social/posts
 * Fetches recent Facebook Page posts and Instagram Business media with engagement counts
 */
export const getSocialFeed = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { connectionId, pageId, limit } = req.query;
    const parsedLimit = Math.min(Math.max(parseInt(String(limit || '24'), 10) || 24, 1), 50);
    const { pageAccessToken, accountId, igUserId } = await resolveSocialCredentials(
      connectionId ? String(connectionId) : undefined,
      pageId ? String(pageId) : undefined
    );

    if (!pageAccessToken || !accountId) {
      return res.status(200).json({
        success: true,
        isConfigured: false,
        data: { posts: [], facebookCount: 0, instagramCount: 0, errors: {} },
      });
    }

    const feed = await fetchSocialPostsFeed(accountId, pageAccessToken, igUserId, parsedLimit);
    return res.status(200).json({ success: true, isConfigured: true, data: feed });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/meta-social/comments?platform=facebook|instagram&postId=...
 * Fetches comments & replies for a Facebook or Instagram post
 */
export const getPostComments = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const platform = req.query.platform === 'instagram' ? 'instagram' : req.query.platform === 'facebook' ? 'facebook' : null;
    const postId = String(req.query.postId || '').trim();
    const connectionId = req.query.connectionId ? String(req.query.connectionId) : undefined;
    const pageId = req.query.pageId ? String(req.query.pageId) : undefined;

    if (!platform || !postId) {
      return res.status(400).json({ success: false, message: 'Valid platform (facebook/instagram) and postId are required.' });
    }

    const { pageAccessToken } = await resolveSocialCredentials(connectionId, pageId);
    if (!pageAccessToken) {
      return res.status(400).json({ success: false, message: 'Meta Page Access Token is not configured.' });
    }

    const result = await fetchPostComments(platform, postId, pageAccessToken);
    if (!result.success) {
      return res.status(502).json({ success: false, message: result.error, comments: [] });
    }

    return res.status(200).json({ success: true, comments: result.comments });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/meta-social/comments/reply
 * Posts a reply to a Facebook/Instagram comment or adds a comment on a post
 */
export const replyToSocialComment = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { platform, targetId, message, mode, connectionId, pageId } = req.body;
    const validPlatform = platform === 'instagram' ? 'instagram' : platform === 'facebook' ? 'facebook' : null;
    const replyText = String(message || '').trim();
    const cleanTargetId = String(targetId || '').trim();
    const replyMode = mode === 'post' ? 'post' : 'comment';

    if (!validPlatform || !cleanTargetId || !replyText) {
      return res.status(400).json({ success: false, message: 'platform, targetId, and message are required.' });
    }

    const { pageAccessToken } = await resolveSocialCredentials(
      connectionId ? String(connectionId) : undefined,
      pageId ? String(pageId) : undefined
    );
    if (!pageAccessToken) {
      return res.status(400).json({ success: false, message: 'Meta Page Access Token is not configured.' });
    }

    const result = await replyToPostComment(validPlatform, cleanTargetId, replyText, pageAccessToken, replyMode);
    if (!result.success) {
      return res.status(502).json({ success: false, message: result.error || 'Failed to publish comment reply.' });
    }

    trackMetaSocialUsage(`${validPlatform}_comment_replied`, {
      targetId: cleanTargetId,
      mode: replyMode,
      commentId: result.commentId,
    });

    return res.status(200).json({
      success: true,
      message: 'Reply published successfully!',
      commentId: result.commentId,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/meta-social/feed-events
 * Lists recent Page feed webhook events received from Meta
 */
export const getMetaFeedEvents = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit || '15'), 10) || 15, 1), 50);
    const events = await getRecentMetaFeedEvents(limit);
    return res.status(200).json({ success: true, data: events });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

async function deleteInstagramPostWithFallback(
  postId: string,
  primaryToken: string
): Promise<{ success: boolean; error?: string }> {
  const first = await deleteInstagramPost(postId, primaryToken);
  if (first.success) return first;

  const sysToken = process.env.META_SYSTEM_USER_TOKEN || '';
  if (sysToken && sysToken !== primaryToken) {
    const second = await deleteInstagramPost(postId, sysToken);
    if (second.success) return second;
  }
  return first;
}

/**
 * PUT /api/meta-social/posts/:postId
 * Edits an existing Facebook/Instagram post (in-place caption/settings or safe republish + replace)
 */
export const editSocialPost = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const postId = String(req.params.postId || '').trim();
    const {
      platform: rawPlatform,
      mode: rawMode,
      message,
      imageUrl,
      link,
      deletePrevious,
      commentEnabled,
      connectionId,
      pageId,
    } = req.body;

    const platform = rawPlatform === 'instagram' ? 'instagram' : 'facebook';
    const text = String(message || '').trim();
    const mediaUrl = String(imageUrl || '').trim();
    const linkUrl = String(link || '').trim();
    const mode = rawMode === 'republish' || rawMode === 'comment_toggle' ? rawMode : 'caption';

    if (!postId) {
      return res.status(400).json({ success: false, message: 'postId is required.' });
    }

    const { pageAccessToken, accountId, igUserId } = await resolveSocialCredentials(
      connectionId ? String(connectionId) : undefined,
      pageId ? String(pageId) : undefined
    );
    if (!pageAccessToken) {
      return res.status(400).json({ success: false, message: 'Meta Page Access Token is not configured.' });
    }

    // 1. Instagram native comment toggle (in-place)
    if (platform === 'instagram' && mode === 'comment_toggle') {
      const toggleRes = await updateInstagramPostComments(postId, Boolean(commentEnabled), pageAccessToken);
      if (!toggleRes.success) {
        return res.status(502).json({ success: false, message: toggleRes.error || 'Failed to update Instagram comments setting.' });
      }
      trackMetaSocialUsage('instagram_comment_setting_updated', { postId, commentEnabled: Boolean(commentEnabled) });
      return res.status(200).json({
        success: true,
        mode: 'comment_toggle',
        message: commentEnabled ? 'Comments enabled on Instagram post!' : 'Comments disabled on Instagram post!',
      });
    }

    if (!text) {
      return res.status(400).json({ success: false, message: 'Updated post caption/message is required.' });
    }

    // 2. Facebook native in-place caption edit
    if (platform === 'facebook' && mode === 'caption') {
      const result = await updateFacebookPost(postId, text, pageAccessToken);
      if (!result.success) {
        return res.status(502).json({ success: false, message: result.error || 'Failed to update post.' });
      }
      trackMetaSocialUsage('facebook_post_edited', { postId });
      return res.status(200).json({
        success: true,
        mode: 'caption',
        message: 'Facebook Page post caption updated successfully!',
      });
    }

    // 3. Republish updated post (text + media/link) and optionally delete previous post
    if (platform === 'instagram') {
      if (!igUserId) {
        return res.status(400).json({ success: false, message: 'No linked Instagram Business Account found.' });
      }
      if (!mediaUrl) {
        return res.status(400).json({
          success: false,
          message: 'Instagram requires an image or video URL to publish an updated post.',
        });
      }

      const publishResult = await publishInstagramPost(igUserId, pageAccessToken, {
        caption: text,
        imageUrl: mediaUrl,
      });

      if (!publishResult.success) {
        return res.status(502).json({
          success: false,
          message: publishResult.error || 'Failed to publish updated Instagram post. Original post was not modified.',
        });
      }

      let previousDeleted = false;
      let deleteWarning: string | undefined;
      if (deletePrevious !== false) {
        const delResult = await deleteInstagramPostWithFallback(postId, pageAccessToken);
        previousDeleted = delResult.success;
        if (!delResult.success) {
          deleteWarning = delResult.error;
        }
      }

      trackMetaSocialUsage('instagram_post_republished', {
        previousPostId: postId,
        newPostId: publishResult.postId,
        previousDeleted,
      });

      return res.status(200).json({
        success: true,
        mode: 'republish',
        newPostId: publishResult.postId,
        permalink: publishResult.permalink,
        previousDeleted,
        deleteWarning,
        message: previousDeleted
          ? 'Updated Instagram post published and previous post removed!'
          : deletePrevious === false
          ? 'Updated Instagram post published as a new copy!'
          : `Updated Instagram post published! Meta blocked auto-deleting the old post (${deleteWarning || 'permission restriction'}) — please delete the old post inside Instagram if needed.`,
      });
    }

    // Facebook republish (caption + media/link)
    if (!accountId) {
      return res.status(400).json({ success: false, message: 'No connected Facebook Page ID found.' });
    }

    const fbPublish = await publishFacebookPost(accountId, pageAccessToken, {
      message: text,
      imageUrl: mediaUrl || undefined,
      link: linkUrl || undefined,
    });

    if (!fbPublish.success) {
      return res.status(502).json({
        success: false,
        message: fbPublish.error || 'Failed to publish updated Facebook post. Original post was not deleted.',
      });
    }

    let previousDeleted = false;
    let deleteWarning: string | undefined;
    if (deletePrevious !== false) {
      const delResult = await deleteFacebookPost(postId, pageAccessToken);
      previousDeleted = delResult.success;
      if (!delResult.success) {
        deleteWarning = delResult.error;
      }
    }

    trackMetaSocialUsage('facebook_post_republished', { previousPostId: postId, newPostId: fbPublish.postId, previousDeleted });
    return res.status(200).json({
      success: true,
      mode: 'republish',
      newPostId: fbPublish.postId,
      previousDeleted,
      deleteWarning,
      message: previousDeleted
        ? 'Updated Facebook post published and previous post removed!'
        : deletePrevious === false
        ? 'Updated Facebook post published as a new copy!'
        : `Updated Facebook post published! Could not delete previous post (${deleteWarning || 'Meta error'}).`,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * DELETE /api/meta-social/posts/:postId
 * Deletes a published Facebook Page post or Instagram Business media post
 */
export const deleteSocialPost = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const postId = String(req.params.postId || '').trim();
    const platform = req.query.platform === 'instagram' ? 'instagram' : 'facebook';
    const connectionId = req.query.connectionId ? String(req.query.connectionId) : undefined;
    const pageId = req.query.pageId ? String(req.query.pageId) : undefined;

    if (!postId) {
      return res.status(400).json({ success: false, message: 'postId is required.' });
    }

    const { pageAccessToken } = await resolveSocialCredentials(connectionId, pageId);
    if (!pageAccessToken) {
      return res.status(400).json({ success: false, message: 'Meta Page Access Token is not configured.' });
    }

    if (platform === 'instagram') {
      const result = await deleteInstagramPostWithFallback(postId, pageAccessToken);
      if (!result.success) {
        return res.status(502).json({
          success: false,
          message: `${result.error || 'Failed to delete Instagram post.'} (Note: Deleting Instagram posts via API requires the "instagram_manage_contents" permission on your Meta App; otherwise delete directly in Instagram.)`,
        });
      }
      trackMetaSocialUsage('instagram_post_deleted', { postId });
      return res.status(200).json({ success: true, message: 'Instagram post deleted successfully!' });
    }

    const result = await deleteFacebookPost(postId, pageAccessToken);
    if (!result.success) {
      return res.status(502).json({ success: false, message: result.error || 'Failed to delete post.' });
    }

    trackMetaSocialUsage('facebook_post_deleted', { postId });
    return res.status(200).json({ success: true, message: 'Facebook Page post deleted successfully!' });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/meta-social/test-connection
 * Tests validity of a provided Meta access token
 */
export const testConnection = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { token } = req.body;
    const testTarget = token || process.env.META_SYSTEM_USER_TOKEN || process.env.META_PAGE_ACCESS_TOKEN || '';

    if (!testTarget) {
      return res.status(400).json({ success: false, message: 'Token is required to test connection.' });
    }

    const result = await testMetaToken(testTarget);
    return res.status(200).json({ success: result.valid, ...result });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/meta-social/preflight
 * Secure administrator-only preflight auditing environment variables, token health,
 * granted permissions, and asset linkages without exposing any secret values.
 */
export const getConnectionPreflight = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const envAudit = {
      META_APP_ID: { present: Boolean(process.env.META_APP_ID), configured: Boolean(process.env.META_APP_ID) },
      META_APP_SECRET: { present: Boolean(process.env.META_APP_SECRET), configured: Boolean(process.env.META_APP_SECRET) },
      META_PAGE_ID: { present: Boolean(process.env.META_PAGE_ID), configured: Boolean(process.env.META_PAGE_ID) },
      META_SYSTEM_USER_TOKEN: { present: Boolean(process.env.META_SYSTEM_USER_TOKEN || process.env.META_PAGE_ACCESS_TOKEN), configured: Boolean(process.env.META_SYSTEM_USER_TOKEN || process.env.META_PAGE_ACCESS_TOKEN) },
      WHATSAPP_PHONE_NUMBER_ID: { present: Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID), configured: Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID) },
      WHATSAPP_BUSINESS_ACCOUNT_ID: { present: Boolean(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID), configured: Boolean(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) },
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: { present: Boolean(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN), configured: Boolean(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) },
      META_WEBHOOK_VERIFY_TOKEN: { present: Boolean(process.env.META_WEBHOOK_VERIFY_TOKEN), configured: Boolean(process.env.META_WEBHOOK_VERIFY_TOKEN) },
      META_AD_ACCOUNT_ID: { present: Boolean(process.env.META_AD_ACCOUNT_ID), configured: Boolean(process.env.META_AD_ACCOUNT_ID) },
      META_GRAPH_API_VERSION: { present: true, version: META_API_VERSIONS.GRAPH_API },
      META_MARKETING_API_VERSION: { present: true, version: META_API_VERSIONS.MARKETING_API },
    };

    const token = process.env.META_SYSTEM_USER_TOKEN || process.env.META_PAGE_ACCESS_TOKEN;
    let tokenValidation: any = { tested: false, valid: false, status: 'NOT_CONFIGURED', error: 'No Meta token present in environment' };

    let grantedScopes: string[] = [];
    let managedPages: any[] = [];

    if (token) {
      const testResult = await testMetaToken(token);
      tokenValidation = {
        tested: true,
        valid: testResult.valid,
        appId: testResult.appId || (testResult.valid ? process.env.META_APP_ID || 'Verified' : undefined),
        tokenType: testResult.type || 'SYSTEM_USER',
        expiresAt: testResult.expiresAt || (testResult.valid ? 'Never (System User)' : undefined),
        scopes: testResult.scopes || [],
        error: testResult.error,
      };
      grantedScopes = testResult.scopes || [];

      if (testResult.valid) {
        managedPages = await fetchConnectedPages(token);
      }
    }

    const hasScope = (scope: string) => grantedScopes.includes(scope);

    // Capabilities breakdown based on actual permissions and configuration
    const pageId = process.env.META_PAGE_ID;
    const pageMatch = managedPages.find((p: any) => p.id === pageId);

    const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || '';
    const waWabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';
    const waToken = process.env.WHATSAPP_ACCESS_TOKEN || process.env.META_WHATSAPP_TOKEN || token || '';
    let waLiveCheck: any = null;
    if (waPhoneId && waToken) {
      try {
        const waBase = `https://graph.facebook.com/${META_API_VERSIONS.WHATSAPP_API}`;
        const [phoneRes, subRes] = await Promise.all([
          fetch(`${waBase}/${encodeURIComponent(waPhoneId)}?fields=display_phone_number,verified_name,code_verification_status,quality_rating&access_token=${encodeURIComponent(waToken)}`, { signal: AbortSignal.timeout(6000) })
            .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => ({})) }))
            .catch((e) => ({ ok: false, body: { error: { message: e?.message } } })),
          waWabaId
            ? fetch(`${waBase}/${encodeURIComponent(waWabaId)}/subscribed_apps?access_token=${encodeURIComponent(waToken)}`, { signal: AbortSignal.timeout(6000) })
                .then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => ({})) }))
                .catch((e) => ({ ok: false, body: { error: { message: e?.message } } }))
            : Promise.resolve(null),
        ]);
        waLiveCheck = {
          phoneReachable: phoneRes.ok,
          displayPhoneNumber: phoneRes.body?.display_phone_number || null,
          verifiedName: phoneRes.body?.verified_name || null,
          phoneError: phoneRes.ok ? null : (phoneRes.body?.error?.message || 'Phone lookup failed'),
          webhookSubscribed: Boolean(subRes?.ok && Array.isArray(subRes.body?.data) && subRes.body.data.length > 0),
          subscribedAppsCount: Array.isArray(subRes?.body?.data) ? subRes.body.data.length : 0,
          wabaError: subRes && !subRes.ok ? (subRes.body?.error?.message || 'WABA subscription check failed') : null,
        };
      } catch (e: any) {
        waLiveCheck = { phoneReachable: false, phoneError: e?.message };
      }
    }

    const capabilities = {
      facebookPage: {
        configured: Boolean(pageId),
        assetFoundInToken: Boolean(pageMatch),
        permissionGranted: hasScope('pages_manage_posts') && hasScope('pages_read_engagement'),
        status: !pageId
          ? 'CONFIGURATION_REQUIRED'
          : !tokenValidation.valid
          ? 'TOKEN_INVALID'
          : hasScope('pages_manage_posts')
          ? 'READY'
          : 'INSUFFICIENT_PERMISSIONS',
      },
      instagram: {
        linked: Boolean(pageMatch?.instagram_business_account),
        instagramUsername: pageMatch?.instagram_business_account?.username || null,
        publishingPermissionGranted: hasScope('instagram_basic') && hasScope('instagram_content_publish'),
        status: !pageMatch?.instagram_business_account
          ? 'NO_LINKED_ACCOUNT'
          : hasScope('instagram_content_publish')
          ? 'READY'
          : 'INSUFFICIENT_PERMISSIONS',
      },
      whatsApp: {
        configured: Boolean(waPhoneId),
        wabaConfigured: Boolean(waWabaId),
        verifyTokenConfigured: Boolean(process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN),
        messagingPermissionGranted: hasScope('whatsapp_business_messaging'),
        liveCheck: waLiveCheck,
        status: !waPhoneId
          ? 'CONFIGURATION_REQUIRED'
          : !process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN
          ? 'VERIFY_TOKEN_MISSING'
          : waLiveCheck && !waLiveCheck.phoneReachable
          ? 'TOKEN_OR_ASSET_ERROR'
          : waLiveCheck && waWabaId && !waLiveCheck.webhookSubscribed
          ? 'WEBHOOK_NOT_SUBSCRIBED'
          : hasScope('whatsapp_business_messaging') || tokenValidation.valid
          ? 'READY'
          : 'INSUFFICIENT_PERMISSIONS',
      },
      leadAds: {
        verifyTokenConfigured: Boolean(process.env.META_WEBHOOK_VERIFY_TOKEN),
        retrievalPermissionGranted: hasScope('leads_retrieval'),
        status: !process.env.META_WEBHOOK_VERIFY_TOKEN
          ? 'VERIFY_TOKEN_MISSING'
          : hasScope('leads_retrieval') || tokenValidation.valid
          ? 'READY'
          : 'INSUFFICIENT_PERMISSIONS',
      },
      marketingApi: {
        configured: Boolean(process.env.META_AD_ACCOUNT_ID),
        apiVersion: META_API_VERSIONS.MARKETING_API,
        adsPermissionGranted: hasScope('ads_read') || hasScope('ads_management'),
        status: !process.env.META_AD_ACCOUNT_ID
          ? 'CONFIGURATION_REQUIRED'
          : hasScope('ads_read') || hasScope('ads_management')
          ? 'READY'
          : 'INSUFFICIENT_PERMISSIONS',
      },
    };

    return res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      environmentCheck: envAudit,
      tokenValidation,
      capabilities,
    });
  } catch (error: any) {
    console.error('[Connection Preflight Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
