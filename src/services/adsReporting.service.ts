import db from '../models';
import { getMarketingApiBaseUrl } from '../config/metaApiVersions';
import { siteUrl } from './welcomeEmail';

export interface AdCampaignMetric {
  id: string;
  platform: 'facebook' | 'google' | 'instagram' | 'youtube' | 'whatsapp' | 'influencer';
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'DRAFT';
  objective: string;
  budgetInr: number;
  spentInr: number;
  impressions: number;
  clicks: number;
  cpcInr: number;
  ctrPercent: number;
  conversions: number;
  costPerConversionInr: number;
  startDate: string;
  endDate?: string;
  isSimulated?: boolean;
}

export interface AdsOverviewReport {
  isLiveConnected: boolean;
  isGoogleLiveConnected?: boolean;
  source: 'META_MARKETING_API' | 'GOOGLE_ADS_API' | 'META_AND_GOOGLE_API' | 'LOCAL_HYBRID';
  metaAdAccountId?: string;
  googleCustomerId?: string;
  diagnostics?: string;
  googleAdsStatus: 'CONNECTED' | 'CONFIGURATION_REQUIRED' | 'NOT_CONFIGURED';
  googleAdsDiagnostics: string;
  totalSpentInr: number;
  totalImpressions: number;
  totalClicks: number;
  averageCtrPercent: number;
  averageCpcInr: number;
  totalConversions: number;
  costPerConversionInr: number;
  campaigns: AdCampaignMetric[];
  platformBreakdown: {
    facebook: { spent: number; impressions: number; clicks: number; conversions: number };
    google: { spent: number; impressions: number; clicks: number; conversions: number };
  };
}

interface GoogleAdsEnvConfig {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  customerId: string;
  loginCustomerId?: string;
  apiVersion: string;
}

export function getGoogleAdsConfig(): {
  configured: boolean;
  config?: GoogleAdsEnvConfig;
  missingFields: string[];
} {
  const developerToken = String(process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '').trim();
  const clientId = String(process.env.GOOGLE_ADS_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GOOGLE_ADS_CLIENT_SECRET || '').trim();
  const refreshToken = String(process.env.GOOGLE_ADS_REFRESH_TOKEN || '').trim();
  const customerId = String(process.env.GOOGLE_ADS_CUSTOMER_ID || '').replace(/\D/g, '');
  const loginCustomerId = String(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || '').replace(/\D/g, '') || undefined;
  const apiVersion = String(process.env.GOOGLE_ADS_API_VERSION || 'v26').trim();

  const missingFields: string[] = [];
  if (!developerToken) missingFields.push('GOOGLE_ADS_DEVELOPER_TOKEN');
  if (!clientId) missingFields.push('GOOGLE_ADS_CLIENT_ID');
  if (!clientSecret) missingFields.push('GOOGLE_ADS_CLIENT_SECRET');
  if (!refreshToken) missingFields.push('GOOGLE_ADS_REFRESH_TOKEN');
  if (!customerId) missingFields.push('GOOGLE_ADS_CUSTOMER_ID');

  if (missingFields.length > 0) {
    return { configured: false, missingFields };
  }

  return {
    configured: true,
    missingFields: [],
    config: {
      developerToken,
      clientId,
      clientSecret,
      refreshToken,
      customerId,
      loginCustomerId,
      apiVersion,
    },
  };
}

async function exchangeGoogleOAuthAccessToken(
  config: GoogleAdsEnvConfig
): Promise<{ accessToken?: string; error?: string }> {
  try {
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: 'refresh_token',
    });

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(8000),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      return { error: data.error_description || data.error || `Google OAuth HTTP ${res.status}` };
    }
    return { accessToken: data.access_token };
  } catch (err: any) {
    return { error: err?.message || 'Google OAuth token exchange failed' };
  }
}

/**
 * Fetch live campaigns and metrics from Google Ads REST API (googleAds:searchStream)
 */
async function fetchLiveGoogleAdsData(
  config: GoogleAdsEnvConfig
): Promise<{ campaigns: AdCampaignMetric[]; connected: boolean; diagnostics?: string }> {
  const tokenRes = await exchangeGoogleOAuthAccessToken(config);
  if (!tokenRes.accessToken) {
    return {
      campaigns: [],
      connected: false,
      diagnostics: `Google OAuth error: ${tokenRes.error}`,
    };
  }

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${tokenRes.accessToken}`,
      'developer-token': config.developerToken,
      'Content-Type': 'application/json',
    };
    if (config.loginCustomerId) {
      headers['login-customer-id'] = config.loginCustomerId;
    }

    const gaql = `
      SELECT
        campaign.id,
        campaign.name,
        campaign.status,
        campaign.advertising_channel_type,
        campaign.start_date,
        campaign.end_date,
        campaign_budget.amount_micros,
        metrics.cost_micros,
        metrics.impressions,
        metrics.clicks,
        metrics.ctr,
        metrics.average_cpc,
        metrics.conversions,
        metrics.cost_per_conversion
      FROM campaign
      WHERE campaign.status != 'REMOVED'
      ORDER BY metrics.cost_micros DESC
      LIMIT 25
    `.trim();

    const endpoint = `https://googleads.googleapis.com/${encodeURIComponent(config.apiVersion)}/customers/${encodeURIComponent(config.customerId)}/googleAds:searchStream`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: gaql }),
      signal: AbortSignal.timeout(10000),
    });

    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      const apiErr =
        payload?.error?.details?.[0]?.errors?.[0]?.message ||
        payload?.[0]?.error?.details?.[0]?.errors?.[0]?.message ||
        payload?.error?.message ||
        `HTTP ${response.status}`;
      return {
        campaigns: [],
        connected: false,
        diagnostics: `Google Ads API (${config.apiVersion}) error: ${apiErr}`,
      };
    }

    const chunks = Array.isArray(payload) ? payload : [payload];
    const rawRows = chunks.flatMap((chunk: any) => (Array.isArray(chunk?.results) ? chunk.results : []));

    const liveCampaigns: AdCampaignMetric[] = rawRows.map((row: any) => {
      const c = row.campaign || {};
      const budgetMicros = Number(row.campaignBudget?.amountMicros || 0);
      const metrics = row.metrics || {};

      const spentInr = Number((Number(metrics.costMicros || 0) / 1_000_000).toFixed(2));
      const budgetInr = Number((budgetMicros / 1_000_000).toFixed(2));
      const impressions = parseInt(String(metrics.impressions || '0'), 10);
      const clicks = parseInt(String(metrics.clicks || '0'), 10);
      const ctrPercent = Number((Number(metrics.ctr || 0) * 100).toFixed(2));
      const cpcInr = Number((Number(metrics.averageCpc || 0) / 1_000_000).toFixed(2));
      const conversions = Number(Number(metrics.conversions || 0).toFixed(1));
      const costPerConversionInr =
        conversions > 0
          ? Number((spentInr / conversions).toFixed(2))
          : Number((Number(metrics.costPerConversion || 0) / 1_000_000).toFixed(2));

      const rawStatus = String(c.status || '').toUpperCase();
      const status: AdCampaignMetric['status'] =
        rawStatus === 'ENABLED' ? 'ACTIVE' : rawStatus === 'PAUSED' ? 'PAUSED' : 'DRAFT';

      return {
        id: `ggl-${c.id || Math.random().toString(36).slice(2, 8)}`,
        platform: 'google',
        name: c.name || 'Google Ads Campaign',
        status,
        objective: String(c.advertisingChannelType || 'SEARCH'),
        budgetInr,
        spentInr,
        impressions,
        clicks,
        cpcInr,
        ctrPercent,
        conversions,
        costPerConversionInr,
        startDate: c.startDate || new Date().toISOString().split('T')[0],
        endDate: c.endDate || undefined,
        isSimulated: false,
      };
    });

    return {
      campaigns: liveCampaigns,
      connected: true,
      diagnostics:
        liveCampaigns.length === 0
          ? `Connected to Google Ads API (${config.apiVersion}, Customer ${config.customerId}), 0 campaigns found.`
          : `Live Google Ads campaigns synced (${liveCampaigns.length} campaigns).`,
    };
  } catch (err: any) {
    return {
      campaigns: [],
      connected: false,
      diagnostics: `Google Ads connection failed: ${err?.message || 'Timeout'}`,
    };
  }
}

/**
 * Fetch live insights and campaigns from Meta Marketing API (active version)
 */
async function fetchLiveMetaMarketingData(
  adAccountId: string,
  token: string
): Promise<{ campaigns: AdCampaignMetric[]; connected?: boolean; diagnostics?: string } | null> {
  try {
    const cleanId = adAccountId.replace(/^act_/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const url = `${getMarketingApiBaseUrl()}/act_${cleanId}/campaigns?fields=id,name,status,objective,daily_budget,lifetime_budget,insights{spend,impressions,clicks,cpc,ctr,actions}&limit=25&access_token=${token}`;
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      const msg = (errBody as any)?.error?.message || `HTTP ${response.status}`;
      return { campaigns: [], diagnostics: `Meta Marketing API error: ${msg}` };
    }

    const data: any = await response.json();
    if (!data.data || !Array.isArray(data.data)) {
      return { campaigns: [], diagnostics: 'No campaign records returned by Meta Marketing API.' };
    }

    const liveCampaigns: AdCampaignMetric[] = data.data.map((c: any) => {
      const insight = c.insights?.data?.[0] || {};
      const spent = parseFloat(insight.spend || '0');
      const impressions = parseInt(insight.impressions || '0', 10);
      const clicks = parseInt(insight.clicks || '0', 10);
      const cpc = parseFloat(insight.cpc || '0');
      const ctr = parseFloat(insight.ctr || '0');

      let conversions = 0;
      if (Array.isArray(insight.actions)) {
        const leadAction = insight.actions.find((a: any) =>
          ['lead', 'offsite_conversion.fb_pixel_lead', 'onsite_conversion.lead_grouped'].includes(a.action_type)
        );
        if (leadAction) {
          conversions = parseInt(leadAction.value || '0', 10);
        }
      }

      const budget = parseFloat(c.daily_budget || c.lifetime_budget || '0') / 100;
      const costPerConversion = conversions > 0 ? Number((spent / conversions).toFixed(2)) : 0;

      return {
        id: c.id,
        platform: 'facebook' as const,
        name: c.name || 'Meta Campaign',
        status: (['ACTIVE', 'PAUSED'].includes(c.status) ? c.status : 'DRAFT') as any,
        objective: c.objective || 'OUTCOME_LEADS',
        budgetInr: budget,
        spentInr: spent,
        impressions,
        clicks,
        cpcInr: cpc,
        ctrPercent: ctr,
        conversions,
        costPerConversionInr: costPerConversion,
        startDate: new Date().toISOString().split('T')[0],
        isSimulated: false,
      };
    });

    return {
      campaigns: liveCampaigns,
      connected: true,
      diagnostics:
        liveCampaigns.length === 0
          ? `Connected to Meta Marketing API (act_${cleanId}), 0 campaigns found on this Ad Account.`
          : undefined,
    };
  } catch (error: any) {
    return { campaigns: [], diagnostics: `Meta API connection timeout or network failure: ${error.message}` };
  }
}

/**
 * Get unified Ads performance report across Facebook & Google
 */
export async function getAdsPerformanceReport(): Promise<AdsOverviewReport> {
  const metaAdAccountId = process.env.META_AD_ACCOUNT_ID;
  const metaToken =
    process.env.META_MARKETING_ACCESS_TOKEN ||
    process.env.META_SYSTEM_USER_TOKEN ||
    process.env.META_PAGE_ACCESS_TOKEN;

  // Google Ads Assessment
  const googleCfg = getGoogleAdsConfig();
  let googleAdsStatus: 'CONNECTED' | 'CONFIGURATION_REQUIRED' | 'NOT_CONFIGURED' = 'CONFIGURATION_REQUIRED';
  let googleAdsDiagnostics =
    googleCfg.missingFields.length > 0
      ? `Missing Google Ads env vars: ${googleCfg.missingFields.join(', ')}. Live sync inactive.`
      : 'Google Ads credentials present in environment.';

  // Count live CRM leads captured with attribution
  let crmAttributionCounts = 0;
  try {
    crmAttributionCounts = await db.CrmLead.count({
      where: db.sequelize.literal(`"adCampaignId" IS NOT NULL OR "fbLeadgenId" IS NOT NULL`),
    });
  } catch (_) {
    crmAttributionCounts = 0;
  }

  let isMetaLive = false;
  let isGoogleLive = false;
  let diagnostics = 'Meta Ad Account not configured in environment (META_AD_ACCOUNT_ID). Displaying local overview.';
  const campaigns: AdCampaignMetric[] = [];

  const [metaLiveResult, googleLiveResult] = await Promise.all([
    metaAdAccountId && metaToken ? fetchLiveMetaMarketingData(metaAdAccountId, metaToken) : Promise.resolve(null),
    googleCfg.configured && googleCfg.config ? fetchLiveGoogleAdsData(googleCfg.config) : Promise.resolve(null),
  ]);

  if (metaLiveResult) {
    if (metaLiveResult.campaigns.length > 0) {
      campaigns.push(...metaLiveResult.campaigns);
      isMetaLive = true;
      diagnostics = 'Live data fetched from Meta Marketing API.';
    } else if (metaLiveResult.connected) {
      isMetaLive = true;
      diagnostics = metaLiveResult.diagnostics || 'Connected to Meta Marketing API (0 campaigns found).';
    } else if (metaLiveResult.diagnostics) {
      diagnostics = metaLiveResult.diagnostics;
    }
  }

  if (googleLiveResult) {
    if (googleLiveResult.connected) {
      campaigns.push(...googleLiveResult.campaigns);
      isGoogleLive = true;
      googleAdsStatus = 'CONNECTED';
      googleAdsDiagnostics = googleLiveResult.diagnostics || 'Live data fetched from Google Ads API.';
    } else {
      googleAdsStatus = 'CONFIGURATION_REQUIRED';
      googleAdsDiagnostics = googleLiveResult.diagnostics || 'Google Ads API authentication failed.';
    }
  }

  const source: AdsOverviewReport['source'] =
    isMetaLive && isGoogleLive
      ? 'META_AND_GOOGLE_API'
      : isMetaLive
      ? 'META_MARKETING_API'
      : isGoogleLive
      ? 'GOOGLE_ADS_API'
      : 'LOCAL_HYBRID';

  // Only show baseline sample rows when NEITHER Meta nor Google is connected live
  if (!isMetaLive && !isGoogleLive && campaigns.length === 0) {
    campaigns.push(
      {
        id: 'fb-camp-001',
        platform: 'facebook',
        name: 'Resin Art Masterclass - Meta Lead Gen',
        status: 'ACTIVE',
        objective: 'OUTCOME_LEADS',
        budgetInr: 15000,
        spentInr: 8450,
        impressions: 42100,
        clicks: 1240,
        cpcInr: 6.81,
        ctrPercent: 2.95,
        conversions: Math.max(14, crmAttributionCounts),
        costPerConversionInr: 603.57,
        startDate: '2026-11-01',
        isSimulated: true,
      },
      {
        id: 'fb-camp-002',
        platform: 'facebook',
        name: 'Madhubani & Traditional Arts - Retargeting',
        status: 'ACTIVE',
        objective: 'CONVERSIONS',
        budgetInr: 10000,
        spentInr: 5200,
        impressions: 21300,
        clicks: 860,
        cpcInr: 6.05,
        ctrPercent: 4.04,
        conversions: 9,
        costPerConversionInr: 577.78,
        startDate: '2026-11-10',
        isSimulated: true,
      },
      {
        id: 'ggl-camp-001',
        platform: 'google',
        name: '[Draft] Google Search - Online Art Certification India',
        status: 'DRAFT',
        objective: 'SEARCH_LEADS',
        budgetInr: 20000,
        spentInr: 0,
        impressions: 0,
        clicks: 0,
        cpcInr: 0,
        ctrPercent: 0,
        conversions: 0,
        costPerConversionInr: 0,
        startDate: '2026-11-05',
        isSimulated: true,
      }
    );
  }

  let totalSpent = 0;
  let totalImpressions = 0;
  let totalClicks = 0;
  let totalConversions = 0;

  let fbSpent = 0, fbImp = 0, fbClicks = 0, fbConv = 0;
  let gglSpent = 0, gglImp = 0, gglClicks = 0, gglConv = 0;

  for (const c of campaigns) {
    totalSpent += c.spentInr;
    totalImpressions += c.impressions;
    totalClicks += c.clicks;
    totalConversions += c.conversions;

    if (c.platform === 'facebook' || c.platform === 'instagram') {
      fbSpent += c.spentInr;
      fbImp += c.impressions;
      fbClicks += c.clicks;
      fbConv += c.conversions;
    } else {
      gglSpent += c.spentInr;
      gglImp += c.impressions;
      gglClicks += c.clicks;
      gglConv += c.conversions;
    }
  }

  const avgCtr = totalImpressions > 0 ? Number(((totalClicks / totalImpressions) * 100).toFixed(2)) : 0;
  const avgCpc = totalClicks > 0 ? Number((totalSpent / totalClicks).toFixed(2)) : 0;
  const costPerConv = totalConversions > 0 ? Number((totalSpent / totalConversions).toFixed(2)) : 0;

  return {
    isLiveConnected: isMetaLive,
    isGoogleLiveConnected: isGoogleLive,
    source,
    metaAdAccountId: metaAdAccountId || undefined,
    googleCustomerId: googleCfg.config?.customerId || undefined,
    diagnostics,
    googleAdsStatus,
    googleAdsDiagnostics,
    totalSpentInr: totalSpent,
    totalImpressions,
    totalClicks,
    averageCtrPercent: avgCtr,
    averageCpcInr: avgCpc,
    totalConversions,
    costPerConversionInr: costPerConv,
    campaigns,
    platformBreakdown: {
      facebook: { spent: fbSpent, impressions: fbImp, clicks: fbClicks, conversions: fbConv },
      google: { spent: gglSpent, impressions: gglImp, clicks: gglClicks, conversions: gglConv },
    },
  };
}

/**
 * Strict safety guard: Proposes a new draft campaign without spending any budget
 */
export async function proposeAdCampaignDraft(input: {
  platform: 'facebook' | 'google' | 'instagram' | 'youtube' | 'whatsapp' | 'influencer';
  name: string;
  objective: string;
  dailyBudgetInr: number;
  targetAudience: string;
  creativeHeadline: string;
  creativeBody: string;
}): Promise<any> {
  const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const trackingUrl = `${siteUrl()}/?utm_source=${input.platform}&utm_medium=campaign&utm_campaign=${slug}`;
  return {
    success: true,
    message: 'Campaign created successfully as DRAFT. Zero advertising spend enforced. Shareable tracking URL generated.',
    isDraftOnly: true,
    zeroSpendEnforced: true,
    trackingUrl,
    draftData: {
      ...input,
      trackingUrl,
      status: 'DRAFT',
      createdAt: new Date().toISOString(),
    },
  };
}
