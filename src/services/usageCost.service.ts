import db from '../models';
import { Op } from 'sequelize';

export interface RecordUsageParams {
  integrationName: string; // 'whatsapp' | 'meta_ads' | 'meta_social' | 'google_ads' | 'gemini_ai'
  eventType: string;
  unitsUsed?: number;
  costInr?: number;
  metadata?: any;
}

const SERVICE_BUCKET_ALIASES: Record<string, string> = {
  whatsapp: 'whatsapp',
  whatsapp_cloud_api: 'whatsapp',
  meta_ads: 'meta_ads',
  meta_marketing_api: 'meta_ads',
  meta_social: 'meta_social',
  google_ads: 'google_ads',
  google_ads_api: 'google_ads',
  gemini_ai: 'gemini_ai',
};

function normalizeServiceBucket(serviceName?: string | null): string {
  const key = String(serviceName || 'other').trim().toLowerCase();
  return SERVICE_BUCKET_ALIASES[key] || key;
}

/**
 * Log integration usage and cost in IntegrationUsageLogs (maps cleanly to DB schema)
 */
export async function logUsageEvent(params: RecordUsageParams): Promise<void> {
  try {
    await db.IntegrationUsageLog.create({
      serviceName: params.integrationName as any,
      metricType: params.eventType as any,
      units: Number(params.unitsUsed ?? 1),
      estimatedCostInr: Number(params.costInr ?? 0),
      details: params.metadata || {},
    });
  } catch (err: any) {
    console.warn('[UsageService] Failed to log usage:', err?.message);
  }
}

/**
 * Non-blocking Gemini AI token & cost telemetry shared across AI services
 */
export function logGeminiUsageSafe(source: string, model: string, geminiData: any): void {
  try {
    const usage = geminiData?.usageMetadata || {};
    const promptTokens = Number(usage.promptTokenCount) || 0;
    const outputTokens = Number(usage.candidatesTokenCount) || 0;
    const rawTotal = Number(usage.totalTokenCount) || promptTokens + outputTokens;
    const textLength = String(geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '').length;
    const totalTokens = rawTotal > 0 ? rawTotal : Math.max(1, Math.ceil(textLength / 4));

    const rawCost =
      promptTokens > 0 || outputTokens > 0
        ? promptTokens * 0.0000085 + outputTokens * 0.000034
        : totalTokens * 0.000018;
    const estimatedCostInr = Number(Math.max(0.01, rawCost).toFixed(2));

    logUsageEvent({
      integrationName: 'gemini_ai',
      eventType: source,
      unitsUsed: totalTokens,
      costInr: estimatedCostInr,
      metadata: {
        model,
        promptTokens,
        outputTokens,
        totalTokens,
      },
    }).catch(() => {});
  } catch {
    // Non-blocking telemetry must never affect AI callers
  }
}

/**
 * Get aggregated cost and usage summary across all integrations
 */
export async function getUsageSummary(days: number = 30): Promise<any> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const logs = await db.IntegrationUsageLog.findAll({
    where: {
      createdAt: { [Op.gte]: since },
    },
    order: [['createdAt', 'DESC']],
    limit: 500,
  });

  const totals: Record<string, { totalUnits: number; totalCostInr: number; count: number }> = {
    whatsapp: { totalUnits: 0, totalCostInr: 0, count: 0 },
    meta_social: { totalUnits: 0, totalCostInr: 0, count: 0 },
    meta_ads: { totalUnits: 0, totalCostInr: 0, count: 0 },
    google_ads: { totalUnits: 0, totalCostInr: 0, count: 0 },
    gemini_ai: { totalUnits: 0, totalCostInr: 0, count: 0 },
  };

  let grandTotalCostInr = 0;
  const normalizedLogs: any[] = [];

  for (const row of logs as any[]) {
    const rawService = row.serviceName || row.integrationName || 'other';
    const bucket = normalizeServiceBucket(rawService);
    if (!totals[bucket]) {
      totals[bucket] = { totalUnits: 0, totalCostInr: 0, count: 0 };
    }

    const units = Number(row.units ?? row.unitsUsed) || 0;
    const cost = Number(row.estimatedCostInr ?? row.costInr) || 0;

    totals[bucket].totalUnits += units;
    totals[bucket].totalCostInr += cost;
    totals[bucket].count += 1;
    grandTotalCostInr += cost;

    if (normalizedLogs.length < 50) {
      normalizedLogs.push({
        id: row.id,
        integrationName: rawService,
        eventType: row.metricType || row.eventType || 'event',
        unitsUsed: units,
        costInr: cost,
        metadata: row.details || row.metadata || {},
        createdAt: row.createdAt,
      });
    }
  }

  return {
    days,
    since: since.toISOString(),
    grandTotalCostInr: Number(grandTotalCostInr.toFixed(2)),
    byIntegration: totals,
    recentLogs: normalizedLogs,
  };
}
