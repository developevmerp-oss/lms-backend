import db from '../models';
import { Op } from 'sequelize';

export interface RecordUsageParams {
  integrationName: string; // 'whatsapp' | 'meta_ads' | 'google_ads' | 'gemini_ai'
  eventType: string; // 'outbound_marketing' | 'outbound_utility' | 'ai_prompt' | 'ad_impression'
  unitsUsed?: number;
  costInr?: number;
  metadata?: any;
}

/**
 * Log integration usage and cost in IntegrationUsageLogs
 */
export async function logUsageEvent(params: RecordUsageParams): Promise<void> {
  try {
    await db.IntegrationUsageLog.create({
      integrationName: params.integrationName,
      eventType: params.eventType,
      unitsUsed: params.unitsUsed || 1,
      costInr: params.costInr || 0,
      metadata: params.metadata || null,
    });
  } catch (err: any) {
    console.warn('[UsageService] Failed to log usage:', err?.message);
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
    meta_ads: { totalUnits: 0, totalCostInr: 0, count: 0 },
    google_ads: { totalUnits: 0, totalCostInr: 0, count: 0 },
    gemini_ai: { totalUnits: 0, totalCostInr: 0, count: 0 },
  };

  let grandTotalCostInr = 0;

  for (const log of logs) {
    const key = log.integrationName || 'other';
    if (!totals[key]) {
      totals[key] = { totalUnits: 0, totalCostInr: 0, count: 0 };
    }
    const units = Number(log.unitsUsed) || 0;
    const cost = Number(log.costInr) || 0;

    totals[key].totalUnits += units;
    totals[key].totalCostInr += cost;
    totals[key].count += 1;
    grandTotalCostInr += cost;
  }

  return {
    days,
    since: since.toISOString(),
    grandTotalCostInr: Number(grandTotalCostInr.toFixed(2)),
    byIntegration: totals,
    recentLogs: logs.slice(0, 50),
  };
}
