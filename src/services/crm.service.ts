import db from '../models';
import { Op } from 'sequelize';

// ── NORMALIZATION UTILITIES ─────────────────────────────────────────────────
export const normalizeEmail = (email?: string | null): string | null => {
  if (!email || typeof email !== 'string') return null;
  const clean = email.trim().toLowerCase();
  return clean.length > 0 ? clean : null;
};

export const normalizePhone = (phone?: string | null): string | null => {
  if (!phone || typeof phone !== 'string') return null;
  // Keep only digits and leading plus if present
  let clean = phone.trim().replace(/[^\d+]/g, '');
  if (!clean) return null;

  // Standardize Indian 10-digit formats with leading 0 or 91
  if (clean.startsWith('+91') && clean.length === 13) {
    clean = clean.slice(3);
  } else if (clean.startsWith('91') && clean.length === 12) {
    clean = clean.slice(2);
  } else if (clean.startsWith('0') && clean.length === 11) {
    clean = clean.slice(1);
  } else if (clean.startsWith('+')) {
    clean = clean.slice(1);
  }

  return clean.length >= 7 ? clean : null;
};

// ── DUPLICATE & CONFLICT DETECTOR ──────────────────────────────────────────
export interface DuplicateCheckResult {
  isDuplicate: boolean;
  hasConflict: boolean;
  matchedBy: 'none' | 'email' | 'phone' | 'both_same' | 'conflict_different_leads';
  leadByEmail?: any;
  leadByPhone?: any;
  conflictMessage?: string;
}

export const detectDuplicatesAndConflicts = async (
  email?: string | null,
  phone?: string | null,
  excludeLeadId?: string | null
): Promise<DuplicateCheckResult> => {
  const normEmail = normalizeEmail(email);
  const normPhone = normalizePhone(phone);

  if (!normEmail && !normPhone) {
    return { isDuplicate: false, hasConflict: false, matchedBy: 'none' };
  }

  const whereClause: any = {};
  if (excludeLeadId) {
    whereClause.id = { [Op.ne]: excludeLeadId };
  }

  let leadByEmail: any = null;
  let leadByPhone: any = null;

  if (normEmail) {
    leadByEmail = await db.CrmLead.findOne({
      where: { ...whereClause, normalizedEmail: normEmail },
    });
  }

  if (normPhone) {
    leadByPhone = await db.CrmLead.findOne({
      where: { ...whereClause, normalizedPhone: normPhone },
    });
  }

  // Conflict case: Email matches one existing lead, but phone matches a different existing lead!
  if (leadByEmail && leadByPhone && leadByEmail.id !== leadByPhone.id) {
    return {
      isDuplicate: true,
      hasConflict: true,
      matchedBy: 'conflict_different_leads',
      leadByEmail,
      leadByPhone,
      conflictMessage: `Email matches "${leadByEmail.fullName}" (${leadByEmail.email}) but Phone matches "${leadByPhone.fullName}" (${leadByPhone.phone}). Requires admin review before merging!`,
    };
  }

  if (leadByEmail && leadByPhone && leadByEmail.id === leadByPhone.id) {
    return {
      isDuplicate: true,
      hasConflict: false,
      matchedBy: 'both_same',
      leadByEmail,
      leadByPhone,
    };
  }

  if (leadByEmail) {
    return {
      isDuplicate: true,
      hasConflict: false,
      matchedBy: 'email',
      leadByEmail,
    };
  }

  if (leadByPhone) {
    return {
      isDuplicate: true,
      hasConflict: false,
      matchedBy: 'phone',
      leadByPhone,
    };
  }

  return { isDuplicate: false, hasConflict: false, matchedBy: 'none' };
};

// ── AUDIT LOGGING HELPER ───────────────────────────────────────────────────
export const logCrmActivity = async (
  leadId: string,
  type: string,
  title: string,
  description?: string | null,
  adminUser?: { id: string; name?: string } | null,
  metadata?: any
) => {
  try {
    return await db.CrmActivity.create({
      leadId,
      type,
      title,
      description: description || null,
      performedByAdminId: adminUser?.id || null,
      performedByAdminName: adminUser?.name || 'Administrator',
      metadata: metadata || null,
    });
  } catch (err: any) {
    console.warn('[CRM Activity Log Warning]:', err.message);
    return null;
  }
};

// ── UPDATE NEXT FOLLOW-UP DATE CACHE ───────────────────────────────────────
export const refreshLeadNextFollowUpDate = async (leadId: string): Promise<Date | null> => {
  try {
    const nextFollowUp = await db.CrmFollowUp.findOne({
      where: {
        leadId,
        status: 'pending',
      },
      order: [['scheduledAt', 'ASC']],
    });

    const nextDate = nextFollowUp ? nextFollowUp.scheduledAt : null;
    await db.CrmLead.update(
      { nextFollowUpDate: nextDate },
      { where: { id: leadId }, silent: true }
    );
    return nextDate;
  } catch (err: any) {
    console.warn('[Refresh Follow-up Date Warning]:', err.message);
    return null;
  }
};

// ── IDEMPOTENT WEBINAR REGISTRATIONS SYNC ──────────────────────────────────
export const syncWebinarRegistrationsToCrm = async (adminId?: string) => {
  console.log('🔄 Starting idempotent WebinarRegistrations -> CRM sync...');

  const registrations = await db.WebinarRegistration.findAll({
    order: [['createdAt', 'ASC']],
  });

  let syncedCount = 0;
  let newLeadsCount = 0;
  let linkedCount = 0;

  for (const reg of registrations) {
    const normEmail = normalizeEmail(reg.email);
    const normPhone = normalizePhone(reg.phone);

    if (!normEmail && !normPhone) continue;

    // Check duplicate/conflict
    const check = await detectDuplicatesAndConflicts(reg.email, reg.phone);

    let lead: any = null;

    if (check.hasConflict) {
      // Create separate lead marked with conflict for admin review
      lead = await db.CrmLead.create({
        fullName: reg.name || 'Webinar Attendee',
        email: reg.email,
        normalizedEmail: normEmail,
        phone: reg.phone,
        normalizedPhone: normPhone,
        city: reg.city || null,
        source: reg.source || 'webinar_registration',
        status: reg.attended ? 'demo_attended' : 'new',
        priority: 'warm',
        hasConflict: true,
        conflictNotes: check.conflictMessage,
        whatsappOptIn: true,
        emailOptIn: true,
        consentSource: 'webinar_registration_form',
        consentDate: reg.createdAt || new Date(),
        createdAt: reg.createdAt || new Date(),
      });
      newLeadsCount++;
    } else if (check.leadByEmail || check.leadByPhone) {
      lead = check.leadByEmail || check.leadByPhone;
      // Update missing fields conservatively
      const updates: any = {};
      if (!lead.city && reg.city) updates.city = reg.city;
      if (!lead.email && reg.email) {
        updates.email = reg.email;
        updates.normalizedEmail = normEmail;
      }
      if (!lead.phone && reg.phone) {
        updates.phone = reg.phone;
        updates.normalizedPhone = normPhone;
      }
      if (reg.attended && lead.status === 'new') {
        updates.status = 'demo_attended';
      }
      if (Object.keys(updates).length > 0) {
        await lead.update(updates);
      }
    } else {
      // Brand new lead
      lead = await db.CrmLead.create({
        fullName: reg.name || 'Webinar Attendee',
        email: reg.email,
        normalizedEmail: normEmail,
        phone: reg.phone,
        normalizedPhone: normPhone,
        city: reg.city || null,
        source: reg.source || 'webinar_registration',
        status: reg.attended ? 'demo_attended' : 'new',
        priority: 'warm',
        whatsappOptIn: true,
        emailOptIn: true,
        consentSource: 'webinar_registration_form',
        consentDate: reg.createdAt || new Date(),
        createdAt: reg.createdAt || new Date(),
      });
      newLeadsCount++;
    }

    // Link in junction table idempotently
    if (lead) {
      const [mapping, created] = await db.CrmLeadWebinarRegistration.findOrCreate({
        where: {
          leadId: lead.id,
          webinarRegistrationId: reg.id,
        },
        defaults: {
          leadId: lead.id,
          webinarRegistrationId: reg.id,
          webinarEventId: reg.webinarEventId || null,
          attended: !!reg.attended,
          registeredAt: reg.createdAt || new Date(),
        },
      });

      if (created) {
        linkedCount++;
        // Log registration in activity timeline
        await logCrmActivity(
          lead.id,
          'webinar_attended',
          `Registered for Live Masterclass`,
          reg.notes || (reg.challenge ? `Challenge noted: ${reg.challenge}` : null),
          { id: adminId || '', name: 'System Sync' },
          { webinarRegistrationId: reg.id, webinarEventId: reg.webinarEventId }
        );
      }
    }

    syncedCount++;
  }

  console.log(
    `✅ Webinar -> CRM Sync complete: ${syncedCount} registrations processed, ${newLeadsCount} new leads created, ${linkedCount} junction links verified.`
  );

  return { syncedCount, newLeadsCount, linkedCount };
};

// ── CALCULATE DASHBOARD STATS ──────────────────────────────────────────────
export const calculateCrmStats = async () => {
  const now = new Date();
  // Start of today in IST
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffsetMs);
  
  const startOfTodayIst = new Date(istNow);
  startOfTodayIst.setUTCHours(0, 0, 0, 0);
  const startOfTodayUtc = new Date(startOfTodayIst.getTime() - istOffsetMs);

  const startOfMonthIst = new Date(istNow.getUTCFullYear(), istNow.getUTCMonth(), 1);
  const startOfMonthUtc = new Date(startOfMonthIst.getTime() - istOffsetMs);

  // Queries
  const [
    totalLeads,
    newLeadsToday,
    leadsThisMonth,
    contactedLeads,
    convertedLeads,
    lostLeads,
    followUpsDueToday,
    overdueFollowUps,
  ] = await Promise.all([
    db.CrmLead.count(),
    db.CrmLead.count({ where: { createdAt: { [Op.gte]: startOfTodayUtc } } }),
    db.CrmLead.count({ where: { createdAt: { [Op.gte]: startOfMonthUtc } } }),
    db.CrmLead.count({ where: { status: 'contacted' } }),
    db.CrmLead.count({ where: { status: 'converted' } }),
    db.CrmLead.count({ where: { status: 'lost' } }),
    // Follow-ups due today: pending with scheduledAt between startOfTodayUtc and end of today
    db.CrmFollowUp.count({
      where: {
        status: 'pending',
        scheduledAt: {
          [Op.gte]: startOfTodayUtc,
          [Op.lt]: new Date(startOfTodayUtc.getTime() + 24 * 60 * 60 * 1000),
        },
      },
    }),
    // Overdue follow-ups: pending with scheduledAt strictly before startOfTodayUtc
    db.CrmFollowUp.count({
      where: {
        status: 'pending',
        scheduledAt: { [Op.lt]: startOfTodayUtc },
      },
    }),
  ]);

  const conversionRate = totalLeads > 0 ? Number(((convertedLeads / totalLeads) * 100).toFixed(1)) : 0;

  // Breakdown by Stage
  const rawStages = await db.CrmLead.findAll({
    attributes: [
      'status',
      [db.sequelize.fn('COUNT', db.sequelize.col('id')), 'count'],
    ],
    group: ['status'],
    raw: true,
  });

  const stageBreakdown: Record<string, number> = {
    new: 0,
    contacted: 0,
    interested: 0,
    followup_required: 0,
    demo_attended: 0,
    payment_pending: 0,
    converted: 0,
    not_interested: 0,
    lost: 0,
  };
  for (const s of rawStages) {
    if (s.status in stageBreakdown) {
      stageBreakdown[s.status] = Number(s.count || 0);
    }
  }

  // Breakdown by Source
  const rawSources = await db.CrmLead.findAll({
    attributes: [
      'source',
      [db.sequelize.fn('COUNT', db.sequelize.col('id')), 'count'],
    ],
    group: ['source'],
    raw: true,
  });

  const sourceBreakdown: Record<string, number> = {};
  for (const s of rawSources) {
    sourceBreakdown[s.source || 'other'] = Number(s.count || 0);
  }

  // Priority Breakdown
  const rawPriorities = await db.CrmLead.findAll({
    attributes: [
      'priority',
      [db.sequelize.fn('COUNT', db.sequelize.col('id')), 'count'],
    ],
    group: ['priority'],
    raw: true,
  });

  const priorityBreakdown: Record<string, number> = { hot: 0, warm: 0, cold: 0 };
  for (const p of rawPriorities) {
    if (p.priority in priorityBreakdown) {
      priorityBreakdown[p.priority] = Number(p.count || 0);
    }
  }

  return {
    totalLeads,
    newLeadsToday,
    leadsThisMonth,
    contactedLeads,
    convertedLeads,
    lostLeads,
    followUpsDueToday,
    overdueFollowUps,
    conversionRate,
    stageBreakdown,
    sourceBreakdown,
    priorityBreakdown,
    generatedAtIST: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
  };
};
