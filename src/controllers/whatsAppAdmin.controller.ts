import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { processConsentEvent } from '../services/whatsAppConsent.service';
import { cancelPreDispatch, forceResolveMessage, placeLegalHold, releaseLegalHold } from '../services/whatsAppAdmin.service';
import { sequelize } from '../config/database';
import { QueryTypes } from 'sequelize';

/**
 * Admin WhatsApp Controller
 */

export async function adminOverrideConsent(req: AuthRequest, res: Response): Promise<void> {
  const trustedAdminId = req.user?.id;
  if (!trustedAdminId || req.user?.role !== 'admin') {
    res.status(403).json({ error: 'FORBIDDEN_ADMIN_REQUIRED' });
    return;
  }

  const { phoneNumber, action, justification, legalConsentRef } = req.body;
  if (!phoneNumber || !['ADMIN_OPT_IN', 'ADMIN_OPT_OUT'].includes(action) || !justification) {
    res.status(400).json({ error: 'INVALID_OVERRIDE_PAYLOAD: phoneNumber, action, and justification are required' });
    return;
  }

  try {
    const result = await processConsentEvent({
      rawPhone: phoneNumber,
      eventType: action,
      actor: { type: 'ADMIN', trustedUserId: trustedAdminId },
      adminJustification: justification,
      legalConsentRef,
    });

    res.status(200).json({ success: true, result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function adminCancelQueueItem(req: AuthRequest, res: Response): Promise<void> {
  const trustedAdminId = req.user?.id;
  if (!trustedAdminId || req.user?.role !== 'admin') {
    res.status(403).json({ error: 'FORBIDDEN_ADMIN_REQUIRED' });
    return;
  }

  const { queueId, reason } = req.body;
  if (!queueId || !reason) {
    res.status(400).json({ error: 'queueId and reason are required' });
    return;
  }

  try {
    await cancelPreDispatch(queueId, trustedAdminId, reason);
    res.status(200).json({ success: true, message: 'Message successfully cancelled before dispatch' });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function adminForceResolve(req: AuthRequest, res: Response): Promise<void> {
  const trustedAdminId = req.user?.id;
  if (!trustedAdminId || req.user?.role !== 'admin') {
    res.status(403).json({ error: 'FORBIDDEN_ADMIN_REQUIRED' });
    return;
  }

  const { queueId, justification } = req.body;
  if (!queueId || !justification) {
    res.status(400).json({ error: 'queueId and justification are required' });
    return;
  }

  try {
    await forceResolveMessage(queueId, trustedAdminId, justification);
    res.status(200).json({ success: true, message: 'Message administratively resolved' });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function adminPlaceHold(req: AuthRequest, res: Response): Promise<void> {
  const trustedAdminId = req.user?.id;
  if (!trustedAdminId || req.user?.role !== 'admin') {
    res.status(403).json({ error: 'FORBIDDEN_ADMIN_REQUIRED' });
    return;
  }

  const { queueId, holdReason } = req.body;
  if (!queueId || !holdReason) {
    res.status(400).json({ error: 'queueId and holdReason are required' });
    return;
  }

  try {
    const holdId = await placeLegalHold(queueId, trustedAdminId, holdReason);
    res.status(200).json({ success: true, holdId, message: 'Legal hold placed' });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function adminReleaseHold(req: AuthRequest, res: Response): Promise<void> {
  const trustedAdminId = req.user?.id;
  if (!trustedAdminId || req.user?.role !== 'admin') {
    res.status(403).json({ error: 'FORBIDDEN_ADMIN_REQUIRED' });
    return;
  }

  const { holdId } = req.body;
  if (!holdId) {
    res.status(400).json({ error: 'holdId is required' });
    return;
  }

  try {
    await releaseLegalHold(holdId, trustedAdminId);
    res.status(200).json({ success: true, message: 'Legal hold released' });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}

export async function adminGetQueue(req: AuthRequest, res: Response): Promise<void> {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: 'FORBIDDEN_ADMIN_REQUIRED' });
    return;
  }

  const { status, limit = 50, offset = 0 } = req.query;

  try {
    let whereClause = '';
    const replacements: any = { limit: parseInt(String(limit), 10) || 50, offset: parseInt(String(offset), 10) || 0 };

    if (status) {
      whereClause = 'WHERE "status" = :status';
      replacements.status = status;
    }

    const messages = await sequelize.query(
      `SELECT * FROM "WhatsAppMessageQueue" ${whereClause} ORDER BY "createdAt" DESC LIMIT :limit OFFSET :offset;`,
      { replacements, type: QueryTypes.SELECT }
    );

    const [countResult]: any = await sequelize.query(
      `SELECT count(*) as total FROM "WhatsAppMessageQueue" ${whereClause};`,
      { replacements, type: QueryTypes.SELECT }
    );

    res.status(200).json({
      messages,
      total: parseInt(countResult?.total || '0', 10),
      limit: replacements.limit,
      offset: replacements.offset,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}
