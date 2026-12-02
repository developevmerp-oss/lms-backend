import { Response } from 'express';
import db from '../models';
import { Op } from 'sequelize';
import { AuthRequest } from '../middleware/auth.middleware';
import {
  normalizeEmail,
  normalizePhone,
  detectDuplicatesAndConflicts,
  logCrmActivity,
  refreshLeadNextFollowUpDate,
  syncWebinarRegistrationsToCrm,
  calculateCrmStats,
} from '../services/crm.service';
import { dispatchWorkflowEvent } from '../services/workflowEngine.service';

const ALLOWED_STAGES = [
  'new',
  'contacted',
  'interested',
  'followup_required',
  'demo_attended',
  'payment_pending',
  'converted',
  'not_interested',
  'lost',
];

const ALLOWED_PRIORITIES = ['hot', 'warm', 'cold'];

// ── 1. DASHBOARD STATS ──────────────────────────────────────────────────────
export const getCrmStats = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const stats = await calculateCrmStats();
    return res.status(200).json({ success: true, data: stats });
  } catch (error: any) {
    console.error('[CRM Stats Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 2. GET PAGINATED & FILTERED LEADS ───────────────────────────────────────
export const getLeads = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const {
      page = 1,
      limit = 25,
      search = '',
      status,
      source,
      priority,
      assignedAdminId,
      hasConflict,
      sort = 'newest',
    } = req.query;

    const offset = (Number(page) - 1) * Number(limit);
    const where: any = {};

    // Search query
    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim();
      const normQ = q.toLowerCase();
      const digitsOnly = q.replace(/[^\d]/g, '');

      const searchConditions: any[] = [
        { fullName: { [Op.iLike]: `%${q}%` } },
        { email: { [Op.iLike]: `%${q}%` } },
        { normalizedEmail: { [Op.iLike]: `%${normQ}%` } },
        { phone: { [Op.iLike]: `%${q}%` } },
        { city: { [Op.iLike]: `%${q}%` } },
      ];

      if (digitsOnly.length >= 4) {
        searchConditions.push({ normalizedPhone: { [Op.iLike]: `%${digitsOnly}%` } });
      }

      where[Op.or] = searchConditions;
    }

    // Filters
    if (status && typeof status === 'string' && ALLOWED_STAGES.includes(status)) {
      where.status = status;
    }

    if (source && typeof source === 'string' && source !== 'all') {
      where.source = source;
    }

    if (priority && typeof priority === 'string' && ALLOWED_PRIORITIES.includes(priority)) {
      where.priority = priority;
    }

    if (assignedAdminId && typeof assignedAdminId === 'string' && assignedAdminId !== 'all') {
      where.assignedAdminId = assignedAdminId;
    }

    if (hasConflict === 'true') {
      where.hasConflict = true;
    }

    // Sort order
    let order: any = [['createdAt', 'DESC']];
    if (sort === 'oldest') {
      order = [['createdAt', 'ASC']];
    } else if (sort === 'followup') {
      order = [
        [db.sequelize.literal('"nextFollowUpDate" IS NULL'), 'ASC'],
        ['nextFollowUpDate', 'ASC'],
      ];
    }

    const { count, rows } = await db.CrmLead.findAndCountAll({
      where,
      limit: Number(limit),
      offset,
      order,
      attributes: [
        'id',
        'fullName',
        'email',
        'phone',
        'city',
        'source',
        'interestedCourseOrTier',
        'status',
        'priority',
        'assignedAdminId',
        'assignedAdminName',
        'lastContactedAt',
        'nextFollowUpDate',
        'hasConflict',
        'conflictNotes',
        'convertedStudentId',
        'convertedTransactionId',
        'convertedAt',
        'createdAt',
      ],
      include: [
        {
          model: db.CrmFollowUp,
          as: 'followUps',
          where: { status: 'pending' },
          required: false,
          attributes: ['id', 'scheduledAt', 'title'],
        },
      ],
    });

    return res.status(200).json({
      success: true,
      data: {
        total: count,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(count / Number(limit)),
        leads: rows,
      },
    });
  } catch (error: any) {
    console.error('[CRM Get Leads Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 3. GET LEAD BY ID (FULL TIMELINE & DETAILS) ─────────────────────────────
export const getLeadById = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;

    const lead = await db.CrmLead.findByPk(id, {
      include: [
        {
          model: db.CrmActivity,
          as: 'activities',
          order: [['createdAt', 'DESC']],
        },
        {
          model: db.CrmFollowUp,
          as: 'followUps',
          order: [['scheduledAt', 'ASC']],
        },
        {
          model: db.CrmLeadWebinarRegistration,
          as: 'webinarMappings',
          include: [
            {
              model: db.WebinarRegistration,
              as: 'registration',
              attributes: ['id', 'name', 'email', 'phone', 'city', 'challenge', 'attended', 'createdAt'],
            },
            {
              model: db.WebinarEvent,
              as: 'webinarEvent',
              attributes: ['id', 'title', 'scheduledAt', 'status'],
            },
          ],
        },
        {
          model: db.User,
          as: 'convertedStudent',
          attributes: ['id', 'name', 'email', 'membershipLevel', 'streak', 'points', 'createdAt'],
        },
        {
          model: db.PaymentTransaction,
          as: 'convertedTransaction',
          attributes: ['id', 'orderId', 'paymentId', 'amount', 'currency', 'status', 'tierCode', 'tierName', 'paidAt'],
        },
      ],
    });

    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    return res.status(200).json({ success: true, data: lead });
  } catch (error: any) {
    console.error('[CRM Get Lead Details Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 4. CREATE MANUAL LEAD ───────────────────────────────────────────────────
export const createLead = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const {
      fullName,
      email,
      phone,
      city,
      source = 'manual_entry',
      interestedCourseOrTier,
      priority = 'warm',
      status = 'new',
      notes,
      assignedAdminId,
      whatsappOptIn = false,
      emailOptIn = false,
      consentSource,
      utmSource,
      utmMedium,
      utmCampaign,
      utmTerm,
      utmContent,
      adCampaignId,
      adCampaignName,
      adSetId,
      adId,
      fbLeadgenId,
      googleClickId,
    } = req.body;

    if (!fullName || typeof fullName !== 'string' || !fullName.trim()) {
      return res.status(400).json({ success: false, message: 'Full name is required.' });
    }

    const normEmail = normalizeEmail(email);
    const normPhone = normalizePhone(phone);

    // Duplicate & conflict check
    const check = await detectDuplicatesAndConflicts(email, phone);

    // If duplicate check finds existing lead and user didn't explicitly ask to proceed
    if (check.isDuplicate && !req.body.forceCreate) {
      return res.status(409).json({
        success: false,
        isDuplicate: true,
        hasConflict: check.hasConflict,
        message: check.hasConflict
          ? check.conflictMessage
          : `A lead already exists with this ${check.matchedBy}: "${(check.leadByEmail || check.leadByPhone)?.fullName}".`,
        existingLead: check.leadByEmail || check.leadByPhone,
      });
    }

    // Verify assigned admin if provided
    let assignedAdminName: string | null = null;
    if (assignedAdminId) {
      const adminUser = await db.User.findByPk(assignedAdminId);
      if (adminUser) assignedAdminName = adminUser.name;
    }

    const lead = await db.CrmLead.create({
      fullName: fullName.trim(),
      email: email ? email.trim() : null,
      normalizedEmail: normEmail,
      phone: phone ? phone.trim() : null,
      normalizedPhone: normPhone,
      city: city ? city.trim() : null,
      source,
      interestedCourseOrTier: interestedCourseOrTier || null,
      status: ALLOWED_STAGES.includes(status) ? status : 'new',
      priority: ALLOWED_PRIORITIES.includes(priority) ? priority : 'warm',
      assignedAdminId: assignedAdminId || null,
      assignedAdminName,
      notes: notes || null,
      whatsappOptIn: !!whatsappOptIn,
      emailOptIn: !!emailOptIn,
      consentSource: consentSource || 'manual_entry',
      consentDate: (whatsappOptIn || emailOptIn) ? new Date() : null,
      hasConflict: check.hasConflict,
      conflictNotes: check.conflictMessage || null,
      utmSource: utmSource || null,
      utmMedium: utmMedium || null,
      utmCampaign: utmCampaign || null,
      utmTerm: utmTerm || null,
      utmContent: utmContent || null,
      adCampaignId: adCampaignId || null,
      adCampaignName: adCampaignName || null,
      adSetId: adSetId || null,
      adId: adId || null,
      fbLeadgenId: fbLeadgenId || null,
      googleClickId: googleClickId || null,
    });

    // Log creation activity
    await logCrmActivity(
      lead.id,
      'notes_added',
      'Lead Created',
      `Manual lead entry created via Admin CRM${notes ? `: "${notes}"` : ''}`,
      { id: req.user!.id, name: 'Admin' }
    );

    dispatchWorkflowEvent({
      eventType: 'NEW_LEAD',
      payload: {
        leadId: lead.id,
        studentName: lead.fullName,
        studentEmail: lead.email || undefined,
        studentPhone: lead.phone || undefined,
        courseName: lead.interestedCourseOrTier || 'Resin Art Masterclass',
      },
    }).catch(() => {});

    return res.status(201).json({
      success: true,
      message: 'Lead created successfully.',
      data: lead,
    });
  } catch (error: any) {
    console.error('[CRM Create Lead Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 5. UPDATE LEAD DETAILS ──────────────────────────────────────────────────
export const updateLead = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const {
      fullName,
      email,
      phone,
      city,
      source,
      interestedCourseOrTier,
      priority,
      notes,
      assignedAdminId,
      whatsappOptIn,
      emailOptIn,
    } = req.body;

    const lead = await db.CrmLead.findByPk(id);
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    const updates: any = {};
    if (fullName) updates.fullName = fullName.trim();
    if (email !== undefined) {
      updates.email = email ? email.trim() : null;
      updates.normalizedEmail = normalizeEmail(email);
    }
    if (phone !== undefined) {
      updates.phone = phone ? phone.trim() : null;
      updates.normalizedPhone = normalizePhone(phone);
    }
    if (city !== undefined) updates.city = city ? city.trim() : null;
    if (source) updates.source = source;
    if (interestedCourseOrTier !== undefined) updates.interestedCourseOrTier = interestedCourseOrTier;
    if (priority && ALLOWED_PRIORITIES.includes(priority)) updates.priority = priority;
    if (notes !== undefined) updates.notes = notes;
    if (whatsappOptIn !== undefined) updates.whatsappOptIn = !!whatsappOptIn;
    if (emailOptIn !== undefined) updates.emailOptIn = !!emailOptIn;

    // Assignment change
    if (assignedAdminId !== undefined && assignedAdminId !== lead.assignedAdminId) {
      if (assignedAdminId) {
        const adminUser = await db.User.findByPk(assignedAdminId);
        updates.assignedAdminId = assignedAdminId;
        updates.assignedAdminName = adminUser ? adminUser.name : 'Admin';
        await logCrmActivity(
          lead.id,
          'lead_assigned',
          `Lead Assigned to ${updates.assignedAdminName}`,
          null,
          { id: req.user!.id }
        );
      } else {
        updates.assignedAdminId = null;
        updates.assignedAdminName = null;
      }
    }

    await lead.update(updates);

    return res.status(200).json({
      success: true,
      message: 'Lead updated successfully.',
      data: lead,
    });
  } catch (error: any) {
    console.error('[CRM Update Lead Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 6. UPDATE PIPELINE STAGE ────────────────────────────────────────────────
export const updateLeadStage = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const { status, notes } = req.body;

    if (!status || !ALLOWED_STAGES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid stage. Allowed: ${ALLOWED_STAGES.join(', ')}`,
      });
    }

    const lead = await db.CrmLead.findByPk(id);
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    const oldStatus = lead.status;
    if (oldStatus === status) {
      return res.status(200).json({ success: true, data: lead });
    }

    await lead.update({
      status,
      lastContactedAt: new Date(),
    });

    // Log stage change in activity timeline
    await logCrmActivity(
      lead.id,
      'stage_changed',
      `Pipeline Stage: ${(oldStatus || 'new').toUpperCase()} → ${(status || 'new').toUpperCase()}`,
      notes || null,
      { id: req.user!.id },
      { fromStage: oldStatus, toStage: status }
    );

    return res.status(200).json({
      success: true,
      message: `Stage updated to ${status}.`,
      data: lead,
    });
  } catch (error: any) {
    console.error('[CRM Stage Update Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 7. ADD ACTIVITY LOG (CALL / WHATSAPP / NOTE) ────────────────────────────
export const addLeadActivity = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const { type, title, description, metadata } = req.body;

    const lead = await db.CrmLead.findByPk(id);
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    if (!title || !type) {
      return res.status(400).json({ success: false, message: 'Activity type and title are required.' });
    }

    const activity = await logCrmActivity(
      lead.id,
      type,
      title,
      description,
      { id: req.user!.id },
      metadata
    );

    // Update lastContactedAt
    await lead.update({ lastContactedAt: new Date() });

    return res.status(201).json({
      success: true,
      message: 'Activity recorded.',
      data: activity,
    });
  } catch (error: any) {
    console.error('[CRM Add Activity Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 8. SCHEDULE FOLLOW-UP ───────────────────────────────────────────────────
export const scheduleFollowUp = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const { scheduledAt, title, notes, assignedAdminId } = req.body;

    const lead = await db.CrmLead.findByPk(id);
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    if (!scheduledAt || !title) {
      return res.status(400).json({ success: false, message: 'Title and scheduledAt date/time are required.' });
    }

    let assignedAdminName: string | null = null;
    if (assignedAdminId) {
      const adminUser = await db.User.findByPk(assignedAdminId);
      if (adminUser) assignedAdminName = adminUser.name;
    }

    const followUp = await db.CrmFollowUp.create({
      leadId: lead.id,
      scheduledAt: new Date(scheduledAt),
      title: title.trim(),
      notes: notes || null,
      status: 'pending',
      assignedAdminId: assignedAdminId || req.user!.id,
      assignedAdminName: assignedAdminName || 'Admin',
      createdByAdminId: req.user!.id,
    });

    // Refresh lead cached nextFollowUpDate
    const nextDate = await refreshLeadNextFollowUpDate(lead.id);

    // If lead status is 'new' or 'contacted', automatically advance to 'followup_required' if not already past that
    if (lead.status === 'new' || lead.status === 'contacted') {
      await lead.update({ status: 'followup_required' });
    }

    // Log in timeline
    await logCrmActivity(
      lead.id,
      'followup_scheduled',
      `Follow-up Scheduled: ${title}`,
      `Scheduled for: ${new Date(scheduledAt).toLocaleString('en-IN')}${notes ? ` | Note: ${notes}` : ''}`,
      { id: req.user!.id }
    );

    return res.status(201).json({
      success: true,
      message: 'Follow-up scheduled.',
      data: { followUp, nextFollowUpDate: nextDate },
    });
  } catch (error: any) {
    console.error('[CRM Schedule Follow-up Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 9. MARK FOLLOW-UP COMPLETED ─────────────────────────────────────────────
export const completeFollowUp = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { followUpId } = req.params;
    const { completionNotes } = req.body;

    const followUp = await db.CrmFollowUp.findByPk(followUpId);
    if (!followUp) {
      return res.status(404).json({ success: false, message: 'Follow-up not found.' });
    }

    await followUp.update({
      status: 'completed',
      completedAt: new Date(),
      completionNotes: completionNotes || null,
    });

    // Refresh lead cached nextFollowUpDate
    const nextDate = await refreshLeadNextFollowUpDate(followUp.leadId);

    // Log completion in activity timeline
    await logCrmActivity(
      followUp.leadId,
      'followup_completed',
      `Follow-up Completed: ${followUp.title}`,
      completionNotes ? `Notes: ${completionNotes}` : 'Marked completed.',
      { id: req.user!.id }
    );

    return res.status(200).json({
      success: true,
      message: 'Follow-up completed.',
      data: { followUp, nextFollowUpDate: nextDate },
    });
  } catch (error: any) {
    console.error('[CRM Complete Follow-up Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 10. CONVERT LEAD TO STUDENT (INTEGRITY CHECKED) ─────────────────────────
export const convertLeadToStudent = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const { transactionId, studentId, notes } = req.body;

    const lead = await db.CrmLead.findByPk(id);
    if (!lead) {
      return res.status(404).json({ success: false, message: 'Lead not found.' });
    }

    let linkedStudent: any = null;
    let linkedTx: any = null;

    // Check student linkage
    if (studentId) {
      linkedStudent = await db.User.findByPk(studentId);
      if (!linkedStudent) {
        return res.status(400).json({ success: false, message: 'Specified student account not found.' });
      }
    } else if (lead.normalizedEmail || lead.normalizedPhone) {
      // Auto-lookup matching student without creating duplicates
      const studentWhere: any[] = [];
      if (lead.email) studentWhere.push({ email: lead.email });
      if (lead.phone) studentWhere.push({ phone: lead.phone });
      linkedStudent = await db.User.findOne({
        where: { [Op.or]: studentWhere, role: 'student' },
      });
    }

    // Check verified transaction linkage
    if (transactionId) {
      linkedTx = await db.PaymentTransaction.findByPk(transactionId);
      if (!linkedTx) {
        return res.status(400).json({ success: false, message: 'Transaction record not found.' });
      }
      if (linkedTx.status !== 'completed') {
        return res.status(400).json({
          success: false,
          message: `Cannot link transaction with status "${linkedTx.status}". Only verified "completed" payments qualify for paid conversion.`,
        });
      }
    }

    await lead.update({
      status: 'converted',
      convertedAt: new Date(),
      convertedStudentId: linkedStudent ? linkedStudent.id : lead.convertedStudentId,
      convertedTransactionId: linkedTx ? linkedTx.id : lead.convertedTransactionId,
    });

    // Log conversion in timeline
    await logCrmActivity(
      lead.id,
      'lead_converted',
      `Lead Converted to Paying Student! 🏆`,
      `Linked Student: ${linkedStudent ? linkedStudent.name : 'None'} | Verified Tx: ${linkedTx ? linkedTx.orderId : 'Manual Conversion'}${notes ? ` | Notes: ${notes}` : ''}`,
      { id: req.user!.id },
      { studentId: linkedStudent?.id, transactionId: linkedTx?.id }
    );

    return res.status(200).json({
      success: true,
      message: 'Lead converted successfully.',
      data: lead,
    });
  } catch (error: any) {
    console.error('[CRM Convert Lead Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 11. TODAY & OVERDUE FOLLOW-UPS LIST ──────────────────────────────────────
export const getPendingFollowUps = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const now = new Date();
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istNow = new Date(now.getTime() + istOffsetMs);

    const startOfTodayIst = new Date(istNow);
    startOfTodayIst.setUTCHours(0, 0, 0, 0);
    const startOfTodayUtc = new Date(startOfTodayIst.getTime() - istOffsetMs);
    const endOfTodayUtc = new Date(startOfTodayUtc.getTime() + 24 * 60 * 60 * 1000);

    const [todayList, overdueList] = await Promise.all([
      db.CrmFollowUp.findAll({
        where: {
          status: 'pending',
          scheduledAt: { [Op.gte]: startOfTodayUtc, [Op.lt]: endOfTodayUtc },
        },
        include: [{ model: db.CrmLead, as: 'lead', attributes: ['id', 'fullName', 'phone', 'email', 'status', 'priority'] }],
        order: [['scheduledAt', 'ASC']],
      }),
      db.CrmFollowUp.findAll({
        where: {
          status: 'pending',
          scheduledAt: { [Op.lt]: startOfTodayUtc },
        },
        include: [{ model: db.CrmLead, as: 'lead', attributes: ['id', 'fullName', 'phone', 'email', 'status', 'priority'] }],
        order: [['scheduledAt', 'ASC']],
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        dueToday: todayList,
        overdue: overdueList,
      },
    });
  } catch (error: any) {
    console.error('[CRM Pending Follow-ups Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 12. TRIGGER WEBINAR IDEMPOTENT SYNC ──────────────────────────────────────
export const triggerWebinarSync = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const result = await syncWebinarRegistrationsToCrm(req.user!.id);
    return res.status(200).json({
      success: true,
      message: 'Webinar registrations synchronized to CRM.',
      data: result,
    });
  } catch (error: any) {
    console.error('[CRM Sync Trigger Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 13. EXPORT LEADS TO CSV ──────────────────────────────────────────────────
export const exportLeadsCsv = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const leads = await db.CrmLead.findAll({
      order: [['createdAt', 'DESC']],
      raw: true,
    });

    const headers = [
      'ID',
      'Full Name',
      'Email',
      'Phone',
      'City',
      'Status',
      'Priority',
      'Source',
      'Interested Course/Tier',
      'Assigned Admin',
      'UTM Source',
      'UTM Medium',
      'UTM Campaign',
      'Ad Campaign ID',
      'Ad Campaign Name',
      'FB Leadgen ID',
      'Google Click ID',
      'WhatsApp Opt-In',
      'Created At',
    ];

    const escapeCsv = (val: any) => {
      if (val === null || val === undefined) return '';
      const str = String(val).replace(/"/g, '""');
      return `"${str}"`;
    };

    const rows = leads.map((l: any) => [
      escapeCsv(l.id),
      escapeCsv(l.fullName),
      escapeCsv(l.email),
      escapeCsv(l.phone),
      escapeCsv(l.city),
      escapeCsv(l.status),
      escapeCsv(l.priority),
      escapeCsv(l.source),
      escapeCsv(l.interestedCourseOrTier),
      escapeCsv(l.assignedAdminName),
      escapeCsv(l.utmSource),
      escapeCsv(l.utmMedium),
      escapeCsv(l.utmCampaign),
      escapeCsv(l.adCampaignId),
      escapeCsv(l.adCampaignName),
      escapeCsv(l.fbLeadgenId),
      escapeCsv(l.googleClickId),
      escapeCsv(l.whatsappOptIn ? 'Yes' : 'No'),
      escapeCsv(l.createdAt ? new Date(l.createdAt).toISOString() : ''),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r: any) => r.join(','))].join('\r\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="crm_leads_${Date.now()}.csv"`);
    return res.status(200).send(csvContent);
  } catch (error: any) {
    console.error('[CRM Export CSV Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── 14. BATCH IMPORT LEADS ───────────────────────────────────────────────────
export const importLeadsBatch = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { leads } = req.body;
    if (!Array.isArray(leads) || leads.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'A non-empty "leads" array is required.',
      });
    }

    let createdCount = 0;
    let duplicateCount = 0;
    const errors: string[] = [];

    for (const item of leads) {
      try {
        if (!item.fullName || typeof item.fullName !== 'string' || !item.fullName.trim()) {
          errors.push(`Row missing fullName: ${JSON.stringify(item)}`);
          continue;
        }

        const normEmail = normalizeEmail(item.email);
        const normPhone = normalizePhone(item.phone);

        // Check duplicates
        const check = await detectDuplicatesAndConflicts(item.email, item.phone);
        if (check.isDuplicate) {
          duplicateCount++;
          continue;
        }

        await db.CrmLead.create({
          fullName: item.fullName.trim(),
          email: item.email ? item.email.trim() : null,
          normalizedEmail: normEmail,
          phone: item.phone ? item.phone.trim() : null,
          normalizedPhone: normPhone,
          city: item.city ? item.city.trim() : null,
          source: item.source || 'csv_import',
          interestedCourseOrTier: item.interestedCourseOrTier || null,
          status: ALLOWED_STAGES.includes(item.status) ? item.status : 'new',
          priority: ALLOWED_PRIORITIES.includes(item.priority) ? item.priority : 'warm',
          notes: item.notes || null,
          whatsappOptIn: !!item.whatsappOptIn,
          emailOptIn: !!item.emailOptIn,
          consentSource: 'batch_csv_import',
          utmSource: item.utmSource || null,
          utmMedium: item.utmMedium || null,
          utmCampaign: item.utmCampaign || null,
          adCampaignId: item.adCampaignId || null,
        });

        createdCount++;
      } catch (rowErr: any) {
        errors.push(`Error creating ${item.fullName}: ${rowErr.message}`);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Batch import complete. Created: ${createdCount}, Skipped duplicates: ${duplicateCount}, Errors: ${errors.length}`,
      data: {
        createdCount,
        duplicateCount,
        errorCount: errors.length,
        errors,
      },
    });
  } catch (error: any) {
    console.error('[CRM Batch Import Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
