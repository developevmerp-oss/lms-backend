import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { getAdsPerformanceReport, proposeAdCampaignDraft } from '../services/adsReporting.service';

/**
 * GET /api/ads/performance
 * Returns unified Meta & Google Ads performance analytics
 */
export const getAdsPerformance = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const report = await getAdsPerformanceReport();
    return res.status(200).json({ success: true, data: report });
  } catch (error: any) {
    console.error('[Ads Performance Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/ads/campaigns/draft
 * Generates a draft ad campaign with safety zero-spend enforcement
 */
export const createCampaignDraft = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { platform, name, objective, dailyBudgetInr, targetAudience, creativeHeadline, creativeBody } = req.body;

    if (!name || !platform) {
      return res.status(400).json({ success: false, message: 'Platform and campaign name are required.' });
    }

    const result = await proposeAdCampaignDraft({
      platform,
      name,
      objective: objective || 'LEAD_GENERATION',
      dailyBudgetInr: dailyBudgetInr || 500,
      targetAudience: targetAudience || 'Art enthusiasts in India',
      creativeHeadline: creativeHeadline || 'Learn Resin & Traditional Art',
      creativeBody: creativeBody || 'Join certified online workshops today.',
    });

    return res.status(201).json(result);
  } catch (error: any) {
    console.error('[Create Campaign Draft Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
