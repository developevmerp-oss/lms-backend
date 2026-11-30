/**
 * Centralized Meta API Version Management
 * Decouples Facebook Graph API, Instagram Graph API, Meta Marketing API, and WhatsApp Cloud API
 * so versions can be updated independently via environment variables.
 */

export const META_API_VERSIONS = {
  // Facebook Core Graph API (Pages, Lead Ads, Accounts, Webhooks) - Current v27.0
  GRAPH_API: process.env.META_GRAPH_API_VERSION || 'v27.0',

  // Instagram Graph API (Publishing, Insights, Media Containers) - Current v27.0
  INSTAGRAM_GRAPH: process.env.INSTAGRAM_GRAPH_VERSION || process.env.META_GRAPH_API_VERSION || 'v27.0',

  // Meta Marketing API (Ad accounts, Campaigns, Insights) - Current v26.0
  MARKETING_API: process.env.META_MARKETING_API_VERSION || 'v26.0',

  // WhatsApp Cloud Business API - Current v27.0
  WHATSAPP_API: process.env.WHATSAPP_API_VERSION || process.env.META_GRAPH_API_VERSION || 'v27.0',
};

export function getGraphApiBaseUrl(): string {
  return `https://graph.facebook.com/${META_API_VERSIONS.GRAPH_API}`;
}

export function getInstagramApiBaseUrl(): string {
  return `https://graph.facebook.com/${META_API_VERSIONS.INSTAGRAM_GRAPH}`;
}

export function getMarketingApiBaseUrl(): string {
  return `https://graph.facebook.com/${META_API_VERSIONS.MARKETING_API}`;
}

export function getWhatsAppApiBaseUrl(): string {
  return `https://graph.facebook.com/${META_API_VERSIONS.WHATSAPP_API}`;
}
