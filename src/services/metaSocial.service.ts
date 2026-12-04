import https from 'https';
import db from '../models';
import { sequelize } from '../config/database';
import { QueryTypes } from 'sequelize';
import { normalizeEmail, normalizePhone, detectDuplicatesAndConflicts, logCrmActivity } from './crm.service';
import { getGraphApiBaseUrl, getInstagramApiBaseUrl } from '../config/metaApiVersions';
import { dispatchWorkflowEvent } from './workflowEngine.service';
import { sendWhatsAppNotification } from './whatsAppOutbound.service';
import { resolveConfiguredWhatsAppTemplate } from './whatsAppChat.service';
import { logUsageEvent } from './usageCost.service';

export interface MetaLeadFieldData {
  name: string;
  values: string[];
}

export interface MetaLeadPayload {
  id: string;
  created_time: string;
  ad_id?: string;
  ad_name?: string;
  adset_id?: string;
  adset_name?: string;
  campaign_id?: string;
  campaign_name?: string;
  form_id?: string;
  field_data?: MetaLeadFieldData[];
}

/**
 * Fetch lead details from Meta Graph API given a leadgen_id and access token
 */
export async function fetchMetaLeadDetails(leadgenId: string, pageAccessToken: string): Promise<MetaLeadPayload | null> {
  try {
    const url = `${getGraphApiBaseUrl()}/${leadgenId}?access_token=${encodeURIComponent(pageAccessToken)}`;
    const res = await fetch(url);
    if (!res.ok) {
      const errText = await res.text();
      console.error(`[MetaSocialService] Failed to fetch leadgen ${leadgenId}:`, errText);
      return null;
    }
    const data = await res.json();
    return data as MetaLeadPayload;
  } catch (err: any) {
    console.error(`[MetaSocialService] Graph API error fetching leadgen ${leadgenId}:`, err?.message);
    return null;
  }
}

/**
 * Ingest a Meta Lead Ads event into LMS CRM with deduplication and conflict checks
 */
export async function ingestMetaLead(leadData: MetaLeadPayload, pageId?: string): Promise<{ success: boolean; leadId?: string; reason?: string }> {
  try {
    // 1. Strict Webhook Retry Deduplication by fbLeadgenId
    if (leadData.id) {
      const existingLeadgen = await db.CrmLead.findOne({
        where: { fbLeadgenId: leadData.id },
      });
      if (existingLeadgen) {
        return {
          success: true,
          leadId: existingLeadgen.id,
          reason: 'Duplicate Meta leadgen_id already ingested',
        };
      }
    }

    let fullName = 'Meta Lead';
    let email: string | null = null;
    let phone: string | null = null;
    let city: string | null = null;
    let courseInterest: string | null = null;

    if (Array.isArray(leadData.field_data)) {
      for (const field of leadData.field_data) {
        const key = (field.name || '').toLowerCase();
        const val = field.values?.[0] || '';

        if (key.includes('full_name') || key.includes('name')) {
          fullName = val.trim() || fullName;
        } else if (key.includes('email')) {
          email = val.trim() || null;
        } else if (key.includes('phone') || key.includes('mobile')) {
          phone = val.trim() || null;
        } else if (key.includes('city') || key.includes('location')) {
          city = val.trim() || null;
        } else if (key.includes('course') || key.includes('tier') || key.includes('program')) {
          courseInterest = val.trim() || null;
        }
      }
    }

    const normEmail = normalizeEmail(email);
    const normPhone = normalizePhone(phone);

    // Duplicate check across existing email & phone
    const check = await detectDuplicatesAndConflicts(email, phone);

    if (check.isDuplicate && (check.leadByEmail || check.leadByPhone)) {
      const existing = check.leadByEmail || check.leadByPhone;
      // Update attribution if previously missing
      await existing.update({
        fbLeadgenId: leadData.id,
        adCampaignId: leadData.campaign_id || existing.adCampaignId,
        adCampaignName: leadData.campaign_name || existing.adCampaignName,
        adSetId: leadData.adset_id || existing.adSetId,
        adId: leadData.ad_id || existing.adId,
      });

      await logCrmActivity(
        existing.id,
        'notes_added',
        'Duplicate Meta Lead Ad Ingestion',
        `Meta Lead Ad submitted (Form: ${leadData.form_id || 'N/A'}, Campaign: ${leadData.campaign_name || 'N/A'}), linked to existing profile.`,
        null
      );

      return { success: true, leadId: existing.id, reason: 'Updated existing lead attribution' };
    }

    // Create new CrmLead
    const newLead = await db.CrmLead.create({
      fullName,
      email,
      normalizedEmail: normEmail,
      phone,
      normalizedPhone: normPhone,
      city,
      source: 'facebook_lead_ad',
      interestedCourseOrTier: courseInterest,
      status: 'new',
      priority: 'hot', // Meta Lead Ads express immediate purchase intent
      notes: `Meta Lead Ad Form ID: ${leadData.form_id || 'N/A'} | Campaign: ${leadData.campaign_name || 'N/A'}`,
      whatsappOptIn: true, // Opt-in captured on instant lead form
      consentSource: 'facebook_lead_ad_form',
      consentDate: new Date(),
      fbLeadgenId: leadData.id,
      adCampaignId: leadData.campaign_id || null,
      adCampaignName: leadData.campaign_name || null,
      adSetId: leadData.adset_id || null,
      adId: leadData.ad_id || null,
      hasConflict: check.hasConflict,
      conflictNotes: check.conflictMessage || null,
    });

    await logCrmActivity(
      newLead.id,
      'notes_added',
      'Meta Lead Ad Created',
      `Auto-captured via Facebook Lead Ads from Campaign: ${leadData.campaign_name || leadData.campaign_id || 'N/A'}`,
      null
    );

    let leadWelcomeSent = false;
    let leadWelcomeTemplate: string | undefined;
    try {
      if (newLead.phone && newLead.whatsappOptIn) {
        const tpl = resolveConfiguredWhatsAppTemplate('WA_TEMPLATE_LEAD_WELCOME', [
          newLead.fullName || 'Artist',
          newLead.interestedCourseOrTier || 'Resin Art Masterclass',
        ]);
        if (tpl.templateName) {
          leadWelcomeSent = true;
          leadWelcomeTemplate = tpl.templateName;
          sendWhatsAppNotification({
            leadId: newLead.id,
            phoneNumber: newLead.phone,
            templateName: tpl.templateName,
            parameters: tpl.parameters,
          }).catch((err) => console.warn('⚠️ [WhatsApp Meta Lead Welcome Note]:', err?.message));
        }
      }
    } catch (_) {}

    dispatchWorkflowEvent({
      eventType: 'NEW_LEAD',
      payload: {
        leadId: newLead.id,
        studentName: newLead.fullName,
        studentEmail: newLead.email || undefined,
        studentPhone: newLead.phone || undefined,
        courseName: newLead.interestedCourseOrTier || 'Resin Art Masterclass',
        metadata: {
          directWhatsAppSent: leadWelcomeSent,
          directTemplateName: leadWelcomeTemplate,
        },
      },
    }).catch(() => {});

    logUsageEvent({
      integrationName: 'meta_ads',
      eventType: 'lead_ads_ingested',
      unitsUsed: 1,
      costInr: 0,
      metadata: {
        leadId: newLead.id,
        campaignId: leadData.campaign_id || null,
        campaignName: leadData.campaign_name || null,
        adId: leadData.ad_id || null,
      },
    }).catch(() => {});

    return { success: true, leadId: newLead.id };
  } catch (err: any) {
    console.error('[MetaSocialService] ingestMetaLead error:', err?.message);
    return { success: false, reason: err?.message };
  }
}

/**
 * Resolve the linked Instagram Business Account ID from environment or a Facebook Page ID
 */
export async function resolveInstagramBusinessAccountId(
  pageId: string,
  pageAccessToken: string
): Promise<string> {
  const envIgId = (
    process.env.META_INSTAGRAM_BUSINESS_ACCOUNT_ID ||
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID ||
    ''
  ).trim();
  if (envIgId) return envIgId;
  if (!pageId || !pageAccessToken) return '';

  try {
    const url = `${getGraphApiBaseUrl()}/${pageId}?fields=instagram_business_account{id}&access_token=${encodeURIComponent(pageAccessToken)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return '';
    const data: any = await res.json();
    return data?.instagram_business_account?.id || '';
  } catch {
    return '';
  }
}

/**
 * Fetch Facebook Pages and linked Instagram Business accounts managed by the connected token
 */
export async function fetchConnectedPages(userOrSystemToken: string): Promise<any[]> {
  try {
    const url = `${getGraphApiBaseUrl()}/me/accounts?fields=id,name,access_token,category,tasks,instagram_business_account{id,username,name,profile_picture_url}&access_token=${encodeURIComponent(userOrSystemToken)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      const err = await res.text();
      console.warn('[MetaSocialService] fetchConnectedPages error:', err);
      return [];
    }
    const data: any = await res.json();
    return data?.data || [];
  } catch (err: any) {
    console.warn('[MetaSocialService] fetchConnectedPages exception:', err?.message);
    return [];
  }
}

function isVideoMediaUrl(url: string): boolean {
  return /\.(mp4|mov|webm|m4v)(\?.*)?$/i.test(url) || /\/video\/upload\//i.test(url);
}

function normalizeInstagramImageUrl(url: string): string {
  // Convert uploaded PNG/WebP images hosted on Cloudinary to JPEG on-the-fly for Instagram API compliance
  if (/^https?:\/\/res\.cloudinary\.com\/.+\/image\/upload\/(?!f_jpg)/i.test(url)) {
    return url.replace('/image/upload/', '/image/upload/f_jpg,q_auto/');
  }
  return url;
}

/**
 * Publish a feed post, photo post, or video post to a Facebook Page via Meta Graph API
 */
export async function publishFacebookPost(
  pageId: string,
  pageAccessToken: string,
  content: { message: string; link?: string; imageUrl?: string }
): Promise<{ success: boolean; postId?: string; error?: string }> {
  try {
    let endpoint = `${getGraphApiBaseUrl()}/${pageId}/feed`;
    let body: any = {
      message: content.message,
      access_token: pageAccessToken,
    };

    if (content.imageUrl) {
      if (isVideoMediaUrl(content.imageUrl)) {
        endpoint = `${getGraphApiBaseUrl()}/${pageId}/videos`;
        body = {
          file_url: content.imageUrl,
          description: content.message,
          access_token: pageAccessToken,
        };
      } else {
        endpoint = `${getGraphApiBaseUrl()}/${pageId}/photos`;
        body = {
          url: content.imageUrl,
          caption: content.message,
          access_token: pageAccessToken,
        };
      }
    } else if (content.link) {
      body.link = content.link;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });

    const data: any = await res.json();
    if (!res.ok || data.error) {
      return { success: false, error: data.error?.message || 'Failed to publish post to Facebook Page' };
    }

    return { success: true, postId: data.id || data.post_id };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error publishing to Facebook' };
  }
}

/**
 * Publish an image or video/Reel container post to Instagram Business Account via Meta Graph API
 * Features container readiness polling before publish call
 */
export async function publishInstagramPost(
  igUserId: string,
  accessToken: string,
  content: { caption: string; imageUrl: string }
): Promise<{ success: boolean; postId?: string; permalink?: string; username?: string; error?: string }> {
  try {
    // Validate public HTTP/HTTPS URL
    if (
      !/^https?:\/\//i.test(content.imageUrl) ||
      /localhost|127\.0\.0\.1|192\.168\./i.test(content.imageUrl)
    ) {
      return {
        success: false,
        error: 'Instagram requires a publicly accessible HTTP/HTTPS media URL. Localhost URLs are rejected by Meta.',
      };
    }

    const isVideo = isVideoMediaUrl(content.imageUrl);
    const mediaPayload = isVideo
      ? {
          media_type: 'REELS',
          video_url: content.imageUrl,
          caption: content.caption,
          access_token: accessToken,
        }
      : {
          image_url: normalizeInstagramImageUrl(content.imageUrl),
          caption: content.caption,
          access_token: accessToken,
        };

    // Step 1: Create media container
    const containerUrl = `${getInstagramApiBaseUrl()}/${igUserId}/media`;
    const containerRes = await fetch(containerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mediaPayload),
      signal: AbortSignal.timeout(20000),
    });

    const containerData: any = await containerRes.json();
    if (!containerRes.ok || !containerData.id) {
      return { success: false, error: containerData.error?.message || 'Failed to create Instagram media container' };
    }

    const creationId = containerData.id;

    // Step 2: Poll container status to verify it has finished processing
    let isReady = false;
    let attempts = 0;
    const maxAttempts = 10;

    while (!isReady && attempts < maxAttempts) {
      attempts++;
      const statusUrl = `${getInstagramApiBaseUrl()}/${creationId}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`;
      const statusRes = await fetch(statusUrl, { signal: AbortSignal.timeout(8000) });

      if (statusRes.ok) {
        const statusData: any = await statusRes.json();
        const code = statusData.status_code;
        if (code === 'FINISHED') {
          isReady = true;
          break;
        } else if (code === 'ERROR' || code === 'EXPIRED') {
          return {
            success: false,
            error: `Instagram container processing failed (${code}): ${statusData.status || 'Media could not be processed'}`,
          };
        }
      }

      if (!isReady && attempts < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    // Step 3: Publish media container
    const publishUrl = `${getInstagramApiBaseUrl()}/${igUserId}/media_publish`;
    const publishRes = await fetch(publishUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creation_id: creationId,
        access_token: accessToken,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const publishData: any = await publishRes.json();
    if (!publishRes.ok || !publishData.id) {
      return { success: false, error: publishData.error?.message || 'Failed to publish Instagram media' };
    }

    let permalink: string | undefined;
    let username: string | undefined;
    try {
      const infoRes = await fetch(
        `${getInstagramApiBaseUrl()}/${publishData.id}?fields=permalink,username&access_token=${encodeURIComponent(accessToken)}`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (infoRes.ok) {
        const info: any = await infoRes.json();
        permalink = info?.permalink;
        username = info?.username;
      }
    } catch (_) {}

    return { success: true, postId: publishData.id, permalink, username };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error publishing to Instagram' };
  }
}

export interface SocialFeedPost {
  id: string;
  platform: 'facebook' | 'instagram';
  message: string;
  imageUrl: string | null;
  mediaUrl?: string | null;
  permalink: string | null;
  createdAt: string;
  likesCount: number;
  commentsCount: number;
  sharesCount: number;
  mediaType: string;
}

/**
 * Fetch recent published posts from Facebook Page and Instagram Business Account
 */
export async function fetchSocialPostsFeed(
  pageId: string,
  pageAccessToken: string,
  igUserId?: string,
  limit = 24
): Promise<{
  posts: SocialFeedPost[];
  facebookCount: number;
  instagramCount: number;
  errors: { facebook?: string; instagram?: string };
}> {
  const posts: SocialFeedPost[] = [];
  const errors: { facebook?: string; instagram?: string } = {};
  let facebookCount = 0;
  let instagramCount = 0;

  const fbFields = 'id,message,story,created_time,full_picture,permalink_url,shares,reactions.summary(true),comments.summary(true)';
  const fetchFbPosts = async () => {
    if (!pageId || !pageAccessToken) return null;
    for (const edge of ['published_posts', 'posts']) {
      try {
        const res = await fetch(
          `${getGraphApiBaseUrl()}/${pageId}/${edge}?fields=${fbFields}&limit=${limit}&access_token=${encodeURIComponent(pageAccessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        );
        const body = await res.json();
        if (res.ok && Array.isArray(body?.data)) {
          return { ok: true, body };
        }
        // If published_posts fails with permission error, still return last error after trying fallback
        if (edge === 'posts') {
          return { ok: false, body };
        }
      } catch (err: any) {
        if (edge === 'posts') {
          return { ok: false, body: { error: { message: err?.message } } };
        }
      }
    }
    return null;
  };

  const [fbResult, igResult] = await Promise.all([
    fetchFbPosts(),
    igUserId && pageAccessToken
      ? fetch(
          `${getInstagramApiBaseUrl()}/${igUserId}/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count&limit=${limit}&access_token=${encodeURIComponent(pageAccessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        )
          .then(async (res) => ({ ok: res.ok, body: await res.json() }))
          .catch((err) => ({ ok: false, body: { error: { message: err?.message } } }))
      : Promise.resolve(null),
  ]);

  if (fbResult) {
    if (fbResult.ok && Array.isArray(fbResult.body?.data)) {
      for (const p of fbResult.body.data) {
        facebookCount++;
        posts.push({
          id: p.id,
          platform: 'facebook',
          message: p.message || p.story || '(Shared post)',
          imageUrl: p.full_picture || null,
          mediaUrl: p.full_picture || null,
          permalink: p.permalink_url || null,
          createdAt: p.created_time || new Date().toISOString(),
          likesCount: p.reactions?.summary?.total_count || 0,
          commentsCount: p.comments?.summary?.total_count || 0,
          sharesCount: p.shares?.count || 0,
          mediaType: p.full_picture ? 'PHOTO' : 'TEXT',
        });
      }
    } else if (fbResult.body?.error?.message) {
      errors.facebook = fbResult.body.error.message;
    }
  }

  if (igResult) {
    if (igResult.ok && Array.isArray(igResult.body?.data)) {
      for (const m of igResult.body.data) {
        instagramCount++;
        posts.push({
          id: m.id,
          platform: 'instagram',
          message: m.caption || '(Instagram media)',
          imageUrl: m.thumbnail_url || m.media_url || null,
          mediaUrl: m.media_url || m.thumbnail_url || null,
          permalink: m.permalink || null,
          createdAt: m.timestamp || new Date().toISOString(),
          likesCount: m.like_count || 0,
          commentsCount: m.comments_count || 0,
          sharesCount: 0,
          mediaType: m.media_type || 'IMAGE',
        });
      }
    } else if (igResult.body?.error?.message) {
      errors.instagram = igResult.body.error.message;
    }
  }

  posts.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return { posts, facebookCount, instagramCount, errors };
}

/**
 * Fetch Facebook Page and Instagram engagement metrics and insights
 */
export async function fetchSocialInsights(
  pageId: string,
  pageAccessToken: string,
  igUserId?: string
): Promise<any> {
  const result: any = { page: null, instagram: null };

  try {
    const pageUrl = `${getGraphApiBaseUrl()}/${pageId}?fields=id,name,fan_count,followers_count,picture{url}&access_token=${encodeURIComponent(pageAccessToken)}`;
    const pageRes = await fetch(pageUrl, { signal: AbortSignal.timeout(8000) });
    if (pageRes.ok) {
      const pageData: any = await pageRes.json();
      result.page = {
        ...pageData,
        followers: pageData.followers_count ?? pageData.followers,
        fans: pageData.fan_count ?? pageData.fans,
      };
    }
  } catch (e: any) {
    console.warn('[MetaSocialService] Page insights error:', e?.message);
  }

  if (igUserId) {
    try {
      const igUrl = `${getInstagramApiBaseUrl()}/${igUserId}?fields=id,username,name,followers_count,follows_count,media_count,profile_picture_url,biography&access_token=${encodeURIComponent(pageAccessToken)}`;
      const igRes = await fetch(igUrl, { signal: AbortSignal.timeout(8000) });
      if (igRes.ok) {
        const igData: any = await igRes.json();
        result.instagram = {
          ...igData,
          followers: igData.followers_count ?? igData.followers,
          mediaCount: igData.media_count ?? igData.mediaCount,
        };
      }
    } catch (e: any) {
      console.warn('[MetaSocialService] Instagram insights error:', e?.message);
    }
  }

  return result;
}

/**
 * Test and inspect access token health and permissions
 */
export async function testMetaToken(token: string): Promise<{
  valid: boolean;
  name?: string;
  id?: string;
  appId?: string;
  type?: string;
  expiresAt?: string;
  scopes?: string[];
  error?: string;
}> {
  try {
    const url = `${getGraphApiBaseUrl()}/me?fields=id,name&access_token=${encodeURIComponent(token)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const data: any = await res.json();
    if (!res.ok || data.error) {
      return { valid: false, error: data.error?.message || 'Token verification failed' };
    }

    let scopes: string[] = [];
    let appId: string | undefined = undefined;
    let type: string | undefined = undefined;
    let expiresAt: string | undefined = undefined;

    try {
      const debugUrl = `${getGraphApiBaseUrl()}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(token)}`;
      const debugRes = await fetch(debugUrl, { signal: AbortSignal.timeout(8000) });
      if (debugRes.ok) {
        const debugData: any = await debugRes.json();
        scopes = debugData?.data?.scopes || [];
        appId = debugData?.data?.app_id;
        type = debugData?.data?.type;
        if (debugData?.data?.expires_at === 0) {
          expiresAt = 'Never (Permanent System User Token)';
        } else if (debugData?.data?.expires_at) {
          expiresAt = new Date(debugData.data.expires_at * 1000).toISOString();
        }
      }
    } catch (_) {}

    return { valid: true, id: data.id, name: data.name, appId, type, expiresAt, scopes };
  } catch (err: any) {
    return { valid: false, error: err?.message || 'Network timeout inspecting Meta token' };
  }
}

export interface SocialCommentReply {
  id: string;
  authorName: string;
  text: string;
  createdAt: string;
}

export interface SocialCommentItem {
  id: string;
  platform: 'facebook' | 'instagram';
  authorName: string;
  authorId: string | null;
  text: string;
  createdAt: string;
  likesCount: number;
  replies: SocialCommentReply[];
}

/**
 * Fetch comments and nested replies for a Facebook Page post or Instagram media object
 */
export async function fetchPostComments(
  platform: 'facebook' | 'instagram',
  postId: string,
  accessToken: string
): Promise<{ success: boolean; comments: SocialCommentItem[]; error?: string }> {
  try {
    const url =
      platform === 'facebook'
        ? `${getGraphApiBaseUrl()}/${encodeURIComponent(postId)}/comments?fields=id,message,created_time,from{id,name},like_count,comments{id,message,created_time,from{id,name}}&order=reverse_chronological&limit=25&access_token=${encodeURIComponent(accessToken)}`
        : `${getInstagramApiBaseUrl()}/${encodeURIComponent(postId)}/comments?fields=id,text,timestamp,username,from{id,username},like_count,replies{id,text,timestamp,username,from{id,username}}&limit=25&access_token=${encodeURIComponent(accessToken)}`;

    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    const data: any = await res.json();

    if (!res.ok || data.error) {
      return {
        success: false,
        comments: [],
        error: data.error?.message || `Failed to load ${platform} comments`,
      };
    }

    const rawComments = Array.isArray(data.data) ? data.data : [];
    const comments: SocialCommentItem[] = rawComments.map((c: any) => {
      if (platform === 'facebook') {
        const nested = Array.isArray(c.comments?.data) ? c.comments.data : [];
        return {
          id: c.id,
          platform: 'facebook',
          authorName: c.from?.name || 'Facebook User',
          authorId: c.from?.id || null,
          text: c.message || '',
          createdAt: c.created_time || new Date().toISOString(),
          likesCount: c.like_count || 0,
          replies: nested.map((r: any) => ({
            id: r.id,
            authorName: r.from?.name || 'Facebook User',
            text: r.message || '',
            createdAt: r.created_time || new Date().toISOString(),
          })),
        };
      }

      const igReplies = Array.isArray(c.replies?.data) ? c.replies.data : [];
      return {
        id: c.id,
        platform: 'instagram',
        authorName: c.username ? `@${c.username}` : c.from?.username ? `@${c.from.username}` : 'Instagram User',
        authorId: c.from?.id || null,
        text: c.text || '',
        createdAt: c.timestamp || new Date().toISOString(),
        likesCount: c.like_count || 0,
        replies: igReplies.map((r: any) => ({
          id: r.id,
          authorName: r.username ? `@${r.username}` : r.from?.username ? `@${r.from.username}` : 'Instagram User',
          text: r.text || '',
          createdAt: r.timestamp || new Date().toISOString(),
        })),
      };
    });

    return { success: true, comments };
  } catch (err: any) {
    return { success: false, comments: [], error: err?.message || 'Network error loading comments' };
  }
}

/**
 * Reply to a comment or post a new comment on Facebook Page or Instagram Business media
 */
export async function replyToPostComment(
  platform: 'facebook' | 'instagram',
  targetId: string,
  message: string,
  accessToken: string,
  mode: 'comment' | 'post' = 'comment'
): Promise<{ success: boolean; commentId?: string; error?: string }> {
  try {
    const edge = platform === 'instagram' && mode === 'comment' ? 'replies' : 'comments';
    const base = platform === 'instagram' ? getInstagramApiBaseUrl() : getGraphApiBaseUrl();
    const url = `${base}/${encodeURIComponent(targetId)}/${edge}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        access_token: accessToken,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const data: any = await res.json();
    if (!res.ok || data.error) {
      return {
        success: false,
        error: data.error?.message || `Failed to post reply on ${platform}`,
      };
    }

    return { success: true, commentId: data.id };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error posting comment reply' };
  }
}

/**
 * Persist an incoming Meta Page `feed` webhook event (post, comment, reaction)
 */
export async function recordMetaFeedWebhookEvent(pageId: string, value: any): Promise<void> {
  try {
    await sequelize.query(
      `INSERT INTO "MetaFeedEvents" (
         "id", "pageId", "item", "verb", "postId", "commentId", "parentId",
         "senderId", "senderName", "message", "rawPayload", "createdAt"
       ) VALUES (
         gen_random_uuid(), :pageId, :item, :verb, :postId, :commentId, :parentId,
         :senderId, :senderName, :message, :rawPayload, NOW()
       );`,
      {
        replacements: {
          pageId: String(pageId || ''),
          item: String(value?.item || 'unknown'),
          verb: String(value?.verb || 'add'),
          postId: value?.post_id ? String(value.post_id) : null,
          commentId: value?.comment_id ? String(value.comment_id) : null,
          parentId: value?.parent_id ? String(value.parent_id) : null,
          senderId: value?.from?.id ? String(value.from.id) : null,
          senderName: value?.from?.name ? String(value.from.name) : null,
          message: value?.message ? String(value.message) : null,
          rawPayload: JSON.stringify(value || {}),
        },
        type: QueryTypes.INSERT,
      }
    );
  } catch (err: any) {
    console.warn('[MetaSocialService] Failed to record feed webhook event:', err?.message);
  }
}

/**
 * Fetch recent Meta Page `feed` webhook events
 */
export async function getRecentMetaFeedEvents(limit = 15): Promise<any[]> {
  try {
    const rows = await sequelize.query(
      `SELECT "id", "pageId", "item", "verb", "postId", "commentId", "parentId", "senderId", "senderName", "message", "createdAt"
       FROM "MetaFeedEvents"
       ORDER BY "createdAt" DESC
       LIMIT :limit;`,
      {
        replacements: { limit },
        type: QueryTypes.SELECT,
      }
    );
    return Array.isArray(rows) ? rows : [];
  } catch (err: any) {
    console.warn('[MetaSocialService] Failed to load feed webhook events:', err?.message);
    return [];
  }
}

/**
 * Update the caption/message of an existing Facebook Page post
 */
export async function updateFacebookPost(
  postId: string,
  message: string,
  pageAccessToken: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const url = `${getGraphApiBaseUrl()}/${encodeURIComponent(postId)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, access_token: pageAccessToken }),
      signal: AbortSignal.timeout(10000),
    });
    const data: any = await res.json();
    if (!res.ok || data.error) {
      return { success: false, error: data.error?.message || 'Failed to update Facebook post' };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error updating Facebook post' };
  }
}

/**
 * Enable or disable commenting on an existing Instagram Business media post
 */
export async function updateInstagramPostComments(
  postId: string,
  commentEnabled: boolean,
  accessToken: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const url = `${getInstagramApiBaseUrl()}/${encodeURIComponent(postId)}?comment_enabled=${commentEnabled ? 'true' : 'false'}&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
    });
    const data: any = await res.json();
    if (!res.ok || data.error) {
      return { success: false, error: data.error?.message || 'Failed to update Instagram post comment setting' };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error updating Instagram post' };
  }
}

function deleteOverIpv4(url: string): Promise<{ ok: boolean; data: any }> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'DELETE', family: 4, timeout: 10000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = body ? JSON.parse(body) : {};
          const status = res.statusCode || 500;
          resolve({ ok: status >= 200 && status < 300, data: parsed });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.end();
  });
}

async function deleteMetaNode(
  url: string,
  fallbackError: string,
  forceIpv4 = false
): Promise<{ success: boolean; error?: string }> {
  try {
    let ok = false;
    let data: any = {};

    if (forceIpv4) {
      const result = await deleteOverIpv4(url);
      ok = result.ok;
      data = result.data;
    } else {
      const res = await fetch(url, {
        method: 'DELETE',
        signal: AbortSignal.timeout(10000),
      });
      ok = res.ok;
      data = await res.json();
    }

    if (!ok || data.error || data.success === false) {
      return { success: false, error: data.error?.message || fallbackError };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || fallbackError };
  }
}

/**
 * Delete a published Facebook Page post
 */
export async function deleteFacebookPost(
  postId: string,
  pageAccessToken: string
): Promise<{ success: boolean; error?: string }> {
  const url = `${getGraphApiBaseUrl()}/${encodeURIComponent(postId)}?access_token=${encodeURIComponent(pageAccessToken)}`;
  return deleteMetaNode(url, 'Failed to delete Facebook post', false);
}

/**
 * Delete a published Instagram Business media post
 * Forces IPv4 to avoid Meta Graph API subcode 2207085 IPv6 routing failures on DELETE
 */
export async function deleteInstagramPost(
  postId: string,
  accessToken: string
): Promise<{ success: boolean; error?: string }> {
  const url = `${getInstagramApiBaseUrl()}/${encodeURIComponent(postId)}?access_token=${encodeURIComponent(accessToken)}`;
  return deleteMetaNode(url, 'Failed to delete Instagram post', true);
}

