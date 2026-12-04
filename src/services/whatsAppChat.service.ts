import { Op, QueryTypes } from 'sequelize';
import db from '../models';
import { sequelize } from '../config/database';
import { sendWhatsAppNotification, normalizePhoneNumber } from './whatsAppOutbound.service';
import { logCrmActivity, normalizePhone as normalizeCrmPhone } from './crm.service';
import { logGeminiUsageSafe } from './usageCost.service';
import { getWhatsAppApiBaseUrl } from '../config/metaApiVersions';

export interface RecordChatMessageParams {
  leadId?: string | null;
  userId?: string | null;
  phoneNumber: string;
  direction: 'INBOUND' | 'OUTBOUND';
  senderType: 'USER' | 'AI_BOT' | 'ADMIN' | 'SYSTEM';
  messageType?: 'TEXT' | 'TEMPLATE';
  templateName?: string | null;
  body: string;
  wamid?: string | null;
  queueId?: string | null;
  status?: string;
  metadata?: any;
}

export interface WhatsAppTemplateBlueprint {
  key: string;
  envVar: string;
  configuredName: string;
  recommendedName: string;
  category: 'UTILITY' | 'MARKETING';
  sampleText: string;
  params: string[];
}

export const RECOMMENDED_WHATSAPP_TEMPLATES: Omit<WhatsAppTemplateBlueprint, 'configuredName'>[] = [
  {
    key: 'LEAD_WELCOME',
    envVar: 'WA_TEMPLATE_LEAD_WELCOME',
    recommendedName: 'lead_welcome',
    category: 'MARKETING',
    sampleText: 'Hi {{1}}, thanks for your interest in {{2}} at Ravishing Art Hub! Reply here if you have any questions.',
    params: ['studentName', 'courseName'],
  },
  {
    key: 'STUDENT_WELCOME',
    envVar: 'WA_TEMPLATE_STUDENT_WELCOME',
    recommendedName: 'student_welcome',
    category: 'UTILITY',
    sampleText: 'Welcome to Ravishing Art Hub, {{1}}! Your student account is ready. Log in at ravishingarthub.com/login.',
    params: ['studentName'],
  },
  {
    key: 'WEBINAR_CONFIRMED',
    envVar: 'WA_TEMPLATE_WEBINAR_CONFIRMED',
    recommendedName: 'webinar_confirmed',
    category: 'UTILITY',
    sampleText: 'Hi {{1}}, your seat for {{2}} on {{3}} is confirmed! See you live in class.',
    params: ['studentName', 'webinarTitle', 'webinarDate'],
  },
  {
    key: 'PAYMENT_CONFIRMED',
    envVar: 'WA_TEMPLATE_PAYMENT_CONFIRMED',
    recommendedName: 'payment_confirmed',
    category: 'UTILITY',
    sampleText: 'Thank you {{1}}! Payment of Rs {{2}} for {{3}} is confirmed. Your courses are unlocked.',
    params: ['studentName', 'amount', 'tierName'],
  },
  {
    key: 'INSTALLMENT_REMINDER',
    envVar: 'WA_TEMPLATE_INSTALLMENT_REMINDER',
    recommendedName: 'installment_reminder',
    category: 'UTILITY',
    sampleText: 'Hi {{1}}, reminder that installment #{{2}} of Rs {{3}} for {{4}} is due on {{5}}.',
    params: ['studentName', 'installmentIndex', 'amount', 'tierName', 'dueDate'],
  },
];

/**
 * Helper to resolve configured template name & Meta body component payload when WA_TEMPLATE_* is set
 */
export function resolveConfiguredWhatsAppTemplate(
  envVar: string,
  paramValues: string[]
): { templateName?: string; parameters?: any } {
  const configured = String(process.env[envVar] || '').trim();
  if (!configured) return {};
  const cleanParams = paramValues.map((v) => String(v || '').trim() || '-');
  return {
    templateName: configured,
    parameters:
      configured === 'hello_world' || cleanParams.length === 0
        ? {}
        : {
            components: [
              {
                type: 'body',
                parameters: cleanParams.map((text) => ({ type: 'text', text })),
              },
            ],
          },
  };
}

async function resolvePhoneEntities(rawPhone: string): Promise<{
  e164: string;
  leadId: string | null;
  userId: string | null;
}> {
  const e164 = normalizePhoneNumber(rawPhone) || rawPhone.trim();
  const crmNorm = normalizeCrmPhone(rawPhone);
  let leadId: string | null = null;
  let userId: string | null = null;

  try {
    if (crmNorm) {
      const lead: any = await db.CrmLead.findOne({
        where: { normalizedPhone: crmNorm },
        attributes: ['id', 'convertedStudentId'],
      });
      if (lead) {
        leadId = lead.id;
        userId = lead.convertedStudentId || null;
      }
    }

    if (!userId && (crmNorm || e164)) {
      const variants = Array.from(new Set([e164, crmNorm, e164.replace(/^\+91/, ''), e164.replace(/^\+/, '')].filter(Boolean)));
      const user: any = await db.User.findOne({
        where: { phone: { [Op.in]: variants } },
        attributes: ['id'],
      });
      if (user) {
        userId = user.id;
      }
    }
  } catch {
    // Non-critical linkage
  }

  return { e164, leadId, userId };
}

/**
 * Persist an inbound or outbound message into WhatsAppChatMessages
 */
export async function recordWhatsAppChatMessage(params: RecordChatMessageParams): Promise<void> {
  try {
    const normalized = normalizePhoneNumber(params.phoneNumber);
    if (!normalized || !params.body) return;

    let leadId = params.leadId || null;
    let userId = params.userId || null;

    if (!leadId || !userId) {
      const resolved = await resolvePhoneEntities(normalized);
      leadId = leadId || resolved.leadId;
      userId = userId || resolved.userId;
    }

    await sequelize.query(
      `INSERT INTO "WhatsAppChatMessages" (
         "id", "leadId", "userId", "phoneNumber", "direction", "senderType",
         "messageType", "templateName", "body", "wamid", "queueId", "status", "metadata", "createdAt"
       ) VALUES (
         gen_random_uuid(), :leadId, :userId, :phone, :direction, :senderType,
         :messageType, :templateName, :body, :wamid, :queueId, :status, :metadata, clock_timestamp()
       );`,
      {
        replacements: {
          leadId,
          userId,
          phone: normalized,
          direction: params.direction,
          senderType: params.senderType,
          messageType: params.messageType || 'TEXT',
          templateName: params.templateName || null,
          body: String(params.body),
          wamid: params.wamid || null,
          queueId: params.queueId || null,
          status: params.status || (params.direction === 'INBOUND' ? 'RECEIVED' : 'QUEUED'),
          metadata: JSON.stringify(params.metadata || {}),
        },
        type: QueryTypes.INSERT,
      }
    );
  } catch (err: any) {
    console.warn('[WhatsAppChat] Failed to persist chat message:', err?.message);
  }
}

/**
 * Fetch 2-way WhatsApp conversation thread + consent + 24h session window state
 */
export async function getWhatsAppThread(params: {
  leadId?: string;
  phoneNumber?: string;
  limit?: number;
}): Promise<{
  phoneNumber: string | null;
  consentStatus: string;
  windowOpen: boolean;
  lastInboundAt: string | null;
  messages: any[];
}> {
  let targetPhone = params.phoneNumber ? normalizePhoneNumber(params.phoneNumber) : null;

  if (!targetPhone && params.leadId) {
    const lead: any = await db.CrmLead.findByPk(params.leadId, {
      attributes: ['id', 'phone', 'normalizedPhone'],
    });
    if (lead?.phone || lead?.normalizedPhone) {
      targetPhone = normalizePhoneNumber(lead.phone || lead.normalizedPhone);
    }
  }

  if (!targetPhone && !params.leadId) {
    return { phoneNumber: null, consentStatus: 'UNKNOWN', windowOpen: false, lastInboundAt: null, messages: [] };
  }

  const limit = Math.min(200, Math.max(10, Number(params.limit) || 60));
  const whereParts: string[] = [];
  const replacements: any = { limit };

  if (targetPhone && params.leadId) {
    whereParts.push(`("phoneNumber" = :phone OR "leadId" = :leadId)`);
    replacements.phone = targetPhone;
    replacements.leadId = params.leadId;
  } else if (targetPhone) {
    whereParts.push(`"phoneNumber" = :phone`);
    replacements.phone = targetPhone;
  } else if (params.leadId) {
    whereParts.push(`"leadId" = :leadId`);
    replacements.leadId = params.leadId;
  }

  const messages: any[] = await sequelize.query(
    `SELECT "id", "leadId", "userId", "phoneNumber", "direction", "senderType", "messageType",
            "templateName", "body", "wamid", "queueId", "status", "metadata", "createdAt"
     FROM "WhatsAppChatMessages"
     WHERE ${whereParts.join(' AND ')}
     ORDER BY "createdAt" DESC
     LIMIT :limit;`,
    { replacements, type: QueryTypes.SELECT }
  );

  // Also check 24-hour customer care window from latest inbound message
  const latestInbound = messages.find((m) => m.direction === 'INBOUND');
  const lastInboundAt = latestInbound?.createdAt ? new Date(latestInbound.createdAt).toISOString() : null;
  const windowOpen = Boolean(
    latestInbound?.createdAt && Date.now() - new Date(latestInbound.createdAt).getTime() <= 24 * 60 * 60 * 1000
  );

  let consentStatus = 'UNKNOWN';
  if (targetPhone) {
    const [consent]: any = await sequelize.query(
      `SELECT "status" FROM "WhatsAppConsentMaster" WHERE "phoneNumber" = :phone LIMIT 1;`,
      { replacements: { phone: targetPhone }, type: QueryTypes.SELECT }
    );
    if (consent?.status) consentStatus = consent.status;
  }

  return {
    phoneNumber: targetPhone,
    consentStatus,
    windowOpen,
    lastInboundAt,
    messages: [...messages].reverse(),
  };
}

/**
 * Admin-initiated reply or approved template send from CRM Lead Drawer
 */
export async function sendAdminWhatsAppReply(params: {
  leadId?: string;
  phoneNumber: string;
  adminId: string;
  adminName?: string;
  mode: 'text' | 'template';
  message?: string;
  templateName?: string;
  templateLanguage?: string;
  bodyParams?: string[];
}): Promise<{ success: boolean; queueId?: string; error?: string }> {
  const normalizedPhone = normalizePhoneNumber(params.phoneNumber);
  if (!normalizedPhone) {
    return { success: false, error: 'Invalid phone number. Use valid 10-digit or E.164 format.' };
  }

  const [consent]: any = await sequelize.query(
    `SELECT "status" FROM "WhatsAppConsentMaster" WHERE "phoneNumber" = :phone LIMIT 1;`,
    { replacements: { phone: normalizedPhone }, type: QueryTypes.SELECT }
  );
  if (consent?.status === 'OPTED_OUT') {
    return {
      success: false,
      error: 'Recipient has OPTED OUT of WhatsApp messages (STOP received). Legal override is required before messaging.',
    };
  }

  let leadId = params.leadId || null;
  if (!leadId) {
    const resolved = await resolvePhoneEntities(normalizedPhone);
    leadId = resolved.leadId;
  }

  if (params.mode === 'template') {
    const tplName = String(params.templateName || 'hello_world').trim();
    const tplLang = String(params.templateLanguage || 'en_US').trim();
    const paramValues = Array.isArray(params.bodyParams)
      ? params.bodyParams.map((p) => String(p || '').trim()).filter(Boolean)
      : [];

    const components =
      tplName !== 'hello_world' && paramValues.length > 0
        ? [
            {
              type: 'body',
              parameters: paramValues.map((text) => ({ type: 'text', text })),
            },
          ]
        : [];

    const summaryText =
      paramValues.length > 0
        ? `[Template: ${tplName}] (${paramValues.join(' | ')})`
        : `[Template: ${tplName}]`;

    const res = await sendWhatsAppNotification({
      leadId: leadId || undefined,
      phoneNumber: normalizedPhone,
      templateName: tplName,
      templateLanguage: tplLang,
      parameters: components.length > 0 ? { components } : {},
      skipChatRecord: true,
      senderType: 'ADMIN',
    });

    if (res.success) {
      await recordWhatsAppChatMessage({
        leadId,
        phoneNumber: normalizedPhone,
        direction: 'OUTBOUND',
        senderType: 'ADMIN',
        messageType: 'TEMPLATE',
        templateName: tplName,
        body: summaryText,
        queueId: res.queueId || null,
        status: 'QUEUED',
        metadata: { sentByAdminId: params.adminId, sentByAdminName: params.adminName || 'Admin', bodyParams: paramValues },
      });
      if (leadId) {
        logCrmActivity(
          leadId,
          'whatsapp_sent',
          `WhatsApp Template Sent (${tplName})`,
          `Admin ${params.adminName || 'Staff'} sent template "${tplName}" to ${normalizedPhone}.`,
          { id: params.adminId, name: params.adminName || 'Admin' }
        ).catch(() => {});
      }
    }
    return res;
  }

  const text = String(params.message || '').trim();
  if (!text) {
    return { success: false, error: 'Message text is required.' };
  }

  const res = await sendWhatsAppNotification({
    leadId: leadId || undefined,
    phoneNumber: normalizedPhone,
    text,
    skipChatRecord: true,
    senderType: 'ADMIN',
  });

  if (res.success) {
    await recordWhatsAppChatMessage({
      leadId,
      phoneNumber: normalizedPhone,
      direction: 'OUTBOUND',
      senderType: 'ADMIN',
      messageType: 'TEXT',
      body: text,
      queueId: res.queueId || null,
      status: 'QUEUED',
      metadata: { sentByAdminId: params.adminId, sentByAdminName: params.adminName || 'Admin' },
    });
    if (leadId) {
      logCrmActivity(
        leadId,
        'whatsapp_sent',
        'WhatsApp Reply Sent',
        `Admin ${params.adminName || 'Staff'} sent: "${text.slice(0, 140)}"`,
        { id: params.adminId, name: params.adminName || 'Admin' }
      ).catch(() => {});
    }
  }

  return res;
}

/**
 * Lists live Meta-approved templates (when WABA ID & Token exist) alongside recommended LMS blueprints
 */
export async function listWhatsAppTemplates(): Promise<{
  wabaConfigured: boolean;
  metaTemplates: any[];
  metaError?: string;
  recommendedBlueprints: WhatsAppTemplateBlueprint[];
}> {
  const recommendedBlueprints: WhatsAppTemplateBlueprint[] = RECOMMENDED_WHATSAPP_TEMPLATES.map((tpl) => ({
    ...tpl,
    configuredName: String(process.env[tpl.envVar] || '').trim(),
  }));

  const wabaId = String(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
  const token =
    process.env.WHATSAPP_ACCESS_TOKEN ||
    process.env.META_WHATSAPP_TOKEN ||
    process.env.META_SYSTEM_USER_TOKEN ||
    '';

  if (!wabaId || !token) {
    return { wabaConfigured: false, metaTemplates: [], recommendedBlueprints };
  }

  try {
    const url = `${getWhatsAppApiBaseUrl()}/${encodeURIComponent(wabaId)}/message_templates?fields=id,name,status,category,language,components&limit=50&access_token=${encodeURIComponent(token)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return {
        wabaConfigured: true,
        metaTemplates: [],
        metaError: data.error?.message || `Meta HTTP ${res.status}`,
        recommendedBlueprints,
      };
    }

    return {
      wabaConfigured: true,
      metaTemplates: Array.isArray(data.data) ? data.data : [],
      recommendedBlueprints,
    };
  } catch (err: any) {
    return {
      wabaConfigured: true,
      metaTemplates: [],
      metaError: err?.message || 'Failed to fetch Meta message templates',
      recommendedBlueprints,
    };
  }
}

async function generateGeminiWhatsAppReply(
  inboundText: string,
  senderName: string,
  recentMessages: any[]
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;

  // Load real LMS catalog & next upcoming webinar for factual answers
  const [tiers, courses, nextWebinar]: [any[], any[], any] = await Promise.all([
    db.LevelTier.findAll({
      attributes: ['levelCode', 'name', 'price', 'tagline'],
      order: [['levelCode', 'ASC']],
      limit: 10,
    }).catch(() => []),
    db.Course.findAll({
      where: { isPublished: true },
      attributes: ['title', 'levelCode', 'price'],
      order: [['createdAt', 'DESC']],
      limit: 12,
    }).catch(() => []),
    db.WebinarEvent.findOne({
      where: {
        isActive: true,
        scheduledAt: { [Op.gt]: new Date() },
        status: { [Op.ne]: 'completed' },
      },
      attributes: ['title', 'scheduledAt'],
      order: [['scheduledAt', 'ASC']],
    }).catch(() => null),
  ]);

  const webinarLine = nextWebinar
    ? `${nextWebinar.title} on ${new Date(nextWebinar.scheduledAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`
    : 'Upcoming Live Resin Mastery Masterclass — register at https://www.ravishingarthub.com/webinar';

  if (apiKey) {
    const historySnippet = recentMessages
      .slice(-6)
      .map((m) => `${m.direction === 'INBOUND' ? 'Student' : 'Assistant'}: ${m.body}`)
      .join('\n');

    const systemPrompt = `You are the official WhatsApp Counselor Assistant for Ravishing Art Hub (founded by Vrajangna Patel, India).
Respond warmly, concisely (2 to 5 short lines suitable for WhatsApp), and accurately ONLY using the verified academy data below.

VERIFIED ACADEMY DATA:
- Website: https://www.ravishingarthub.com
- Live Webinar: ${webinarLine} (Free registration: https://www.ravishingarthub.com/webinar)
- Student Login / Courses: https://www.ravishingarthub.com/login
- Membership Tiers: ${JSON.stringify(tiers.map((t: any) => ({ code: t.levelCode, name: t.name, priceInr: t.price, tagline: t.tagline })))}
- Published Courses: ${JSON.stringify(courses.map((c: any) => ({ title: c.title, level: c.levelCode, priceInr: c.price })))}

RULES:
1. Never invent discounts, prices, dates, or policies not present above.
2. If asked about fees/enrollment/syllabus/webinar, give the exact prices/links from above and offer to connect a human counselor.
3. End helpfully without being pushy. Keep plain WhatsApp formatting (short asterisks for emphasis are fine).`;

    const modelsToTry = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
    for (const model of modelsToTry) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(8000),
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text: `Contact Name: ${senderName || 'Student'}\nRecent Chat:\n${historySnippet || '(First message)'}\n\nNew Incoming WhatsApp Message: "${inboundText}"\n\nWrite a helpful WhatsApp reply:`,
                    },
                  ],
                },
              ],
              systemInstruction: { parts: [{ text: systemPrompt }] },
              generationConfig: { temperature: 0.3, maxOutputTokens: 350 },
            }),
          }
        );

        if (res.ok) {
          const geminiData: any = await res.json();
          const candidate = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (candidate && candidate.trim().length > 10) {
            logGeminiUsageSafe('whatsapp_ai_auto_reply', model, geminiData);
            return candidate.trim();
          }
        }
      } catch (err: any) {
        console.warn(`[WhatsApp AI] Model ${model} failed:`, err?.message);
      }
    }
  }

  // Deterministic safe fallback when GEMINI_API_KEY is unset or unavailable
  const lower = inboundText.toLowerCase();
  if (/fee|price|cost|kit|course|tier|level|l0|l1|l2|l3/.test(lower)) {
    const tierSummary = tiers.length
      ? tiers.map((t: any) => `• *${t.name}*: ₹${Number(t.price || 0).toLocaleString('en-IN')}`).join('\n')
      : '• Explore our certified Resin & Traditional Art tiers at https://www.ravishingarthub.com/subscribe';
    return `Hi ${senderName || 'there'}! ✨ Here are our current *Ravishing Art Hub* programs:\n${tierSummary}\n\nJoin our upcoming live session (${webinarLine}) or reply *CALL* to speak with our counselor!`;
  }

  if (/webinar|class|live|workshop|demo|session|zoom/.test(lower)) {
    return `Hi ${senderName || 'there'}! 🎨 Our next live masterclass is *${webinarLine}*.\n\nReserve your free seat here:\nhttps://www.ravishingarthub.com/webinar`;
  }

  return `Hi ${senderName || 'there'}! 🎨 Thank you for messaging *Ravishing Art Hub*.\n\nOur next live session: ${webinarLine}\nFree Webinar Registration: https://www.ravishingarthub.com/webinar\nStudent Portal: https://www.ravishingarthub.com/login\n\nReply with your question (course fees, resin kits, or batch timings) and we'll help right away!`;
}

/**
 * Persists an inbound WhatsApp message and dispatches Gemini AI auto-reply (unless STOP/START or opted-out)
 */
export async function handleInboundWhatsAppMessage(params: {
  rawPhone: string;
  inboundText: string;
  messageId?: string;
  senderName?: string;
  timestamp?: number;
}): Promise<void> {
  const normalizedPhone = normalizePhoneNumber(params.rawPhone);
  if (!normalizedPhone || !params.inboundText.trim()) return;

  let { leadId, userId } = await resolvePhoneEntities(normalizedPhone);

  // Deduplicate webhook redeliveries by Meta messageId (wamid)
  if (params.messageId) {
    const [existing]: any = await sequelize.query(
      `SELECT "id" FROM "WhatsAppChatMessages" WHERE "wamid" = :wamid LIMIT 1;`,
      { replacements: { wamid: params.messageId }, type: QueryTypes.SELECT }
    );
    if (existing) {
      return;
    }
  }

  const upper = params.inboundText.trim().toUpperCase();
  const isConsentKeyword = ['STOP', 'UNSUBSCRIBE', 'START', 'SUBSCRIBE', 'OPTIN'].includes(upper);

  // Auto-create CRM Lead for brand-new inbound WhatsApp numbers so they show immediately in /admin/crm
  if (!leadId && !isConsentKeyword) {
    try {
      const crmNorm = normalizeCrmPhone(normalizedPhone);
      const displayName = (params.senderName || '').trim() || `WhatsApp ${normalizedPhone.slice(-4)}`;
      const createdLead: any = await db.CrmLead.create({
        fullName: displayName,
        phone: normalizedPhone,
        normalizedPhone: crmNorm,
        source: 'whatsapp_inbound',
        interestedCourseOrTier: 'WhatsApp Enquiry',
        status: 'new',
        priority: 'hot',
        whatsappOptIn: true,
        emailOptIn: false,
        consentSource: 'whatsapp_inbound',
        consentDate: new Date(),
        convertedStudentId: userId || null,
        notes: `Auto-created from inbound WhatsApp message: "${params.inboundText.trim().slice(0, 140)}"`,
      });
      if (createdLead?.id) {
        leadId = createdLead.id;
        logCrmActivity(
          createdLead.id,
          'notes_added',
          'Lead Auto-Captured from WhatsApp',
          `New WhatsApp enquiry received from ${normalizedPhone} (${displayName}).`,
          null
        ).catch(() => {});
      }
    } catch (leadErr: any) {
      console.warn('[WhatsAppChat] Auto-create CRM lead skipped:', leadErr?.message);
    }
  }

  // Always record the inbound user message cleanly
  await recordWhatsAppChatMessage({
    leadId,
    userId,
    phoneNumber: normalizedPhone,
    direction: 'INBOUND',
    senderType: 'USER',
    messageType: 'TEXT',
    body: params.inboundText.trim(),
    wamid: params.messageId || null,
    status: 'RECEIVED',
    metadata: { senderName: params.senderName || null, timestamp: params.timestamp || null },
  });

  if (leadId) {
    logCrmActivity(
      leadId,
      'notes_added',
      'Inbound WhatsApp Message',
      `${params.senderName || 'Lead'} wrote: "${params.inboundText.trim().slice(0, 200)}"`,
      null
    ).catch(() => {});
  }

  // Do not run AI conversational reply on compliance keywords or when auto-reply is explicitly disabled
  if (isConsentKeyword) {
    return;
  }
  if (String(process.env.WHATSAPP_AI_AUTO_REPLY_ENABLED || 'true').toLowerCase() === 'false') {
    return;
  }

  // Respect consent master: never auto-reply if OPTED_OUT
  const [consent]: any = await sequelize.query(
    `SELECT "status" FROM "WhatsAppConsentMaster" WHERE "phoneNumber" = :phone LIMIT 1;`,
    { replacements: { phone: normalizedPhone }, type: QueryTypes.SELECT }
  );
  if (consent?.status === 'OPTED_OUT') {
    return;
  }

  try {
    const thread = await getWhatsAppThread({ phoneNumber: normalizedPhone, limit: 8 });
    const aiReply = await generateGeminiWhatsAppReply(
      params.inboundText.trim(),
      params.senderName || 'Art Enthusiast',
      thread.messages
    );

    const dispatchRes = await sendWhatsAppNotification({
      leadId: leadId || undefined,
      userId: userId || undefined,
      phoneNumber: normalizedPhone,
      text: aiReply,
      skipChatRecord: true,
      senderType: 'AI_BOT',
    });

    await recordWhatsAppChatMessage({
      leadId,
      userId,
      phoneNumber: normalizedPhone,
      direction: 'OUTBOUND',
      senderType: 'AI_BOT',
      messageType: 'TEXT',
      body: aiReply,
      queueId: dispatchRes.queueId || null,
      status: dispatchRes.success ? 'QUEUED' : 'FAILED',
      metadata: { inReplyToWamid: params.messageId || null },
    });
  } catch (err: any) {
    console.warn('[WhatsApp AI] Auto-reply failed safely:', err?.message);
  }
}

/**
 * Records outbound replies sent directly from mobile WhatsApp Business App (Coexistence smb_message_echoes)
 */
export async function handleCoexistenceEchoMessage(params: {
  toPhone: string;
  bodyText: string;
  messageId?: string;
}): Promise<void> {
  const normalizedPhone = normalizePhoneNumber(params.toPhone);
  if (!normalizedPhone || !params.bodyText.trim()) return;

  if (params.messageId) {
    const [existing]: any = await sequelize.query(
      `SELECT "id" FROM "WhatsAppChatMessages" WHERE "wamid" = :wamid LIMIT 1;`,
      { replacements: { wamid: params.messageId }, type: QueryTypes.SELECT }
    );
    if (existing) return;
  }

  const { leadId, userId } = await resolvePhoneEntities(normalizedPhone);
  await recordWhatsAppChatMessage({
    leadId,
    userId,
    phoneNumber: normalizedPhone,
    direction: 'OUTBOUND',
    senderType: 'ADMIN',
    messageType: 'TEXT',
    body: params.bodyText.trim(),
    wamid: params.messageId || null,
    status: 'SENT',
    metadata: { source: 'whatsapp_business_app_echo' },
  });
}

/**
 * Lists recent WhatsApp conversations grouped by phoneNumber for Admin CRM Inbox
 */
export async function listWhatsAppConversations(limit = 50): Promise<any[]> {
  try {
    const safeLimit = Math.min(100, Math.max(5, Number(limit) || 50));
    const rows: any[] = await sequelize.query(
      `WITH ranked AS (
         SELECT
           m."id",
           m."phoneNumber",
           m."leadId",
           m."direction",
           m."senderType",
           m."body",
           m."status",
           m."createdAt",
           ROW_NUMBER() OVER (PARTITION BY m."phoneNumber" ORDER BY m."createdAt" DESC) AS rn,
           MAX(CASE WHEN m."direction" = 'INBOUND' THEN m."createdAt" ELSE NULL END) OVER (PARTITION BY m."phoneNumber") AS "lastInboundAt",
           COUNT(*) OVER (PARTITION BY m."phoneNumber") AS "messageCount"
         FROM "WhatsAppChatMessages" m
       )
       SELECT
         r."phoneNumber",
         r."leadId",
         r."direction" AS "lastDirection",
         r."senderType" AS "lastSenderType",
         r."body" AS "lastMessage",
         r."status" AS "lastStatus",
         r."createdAt" AS "lastMessageAt",
         r."lastInboundAt",
         r."messageCount",
         l."fullName" AS "leadName",
         l."status" AS "leadStatus",
         c."status" AS "consentStatus"
       FROM ranked r
       LEFT JOIN "CrmLeads" l ON l."id" = r."leadId"
       LEFT JOIN "WhatsAppConsentMaster" c ON c."phoneNumber" = r."phoneNumber"
       WHERE r.rn = 1
       ORDER BY r."createdAt" DESC
       LIMIT :limit;`,
      { replacements: { limit: safeLimit }, type: QueryTypes.SELECT }
    );

    return rows.map((row) => ({
      phoneNumber: row.phoneNumber,
      leadId: row.leadId || null,
      leadName: row.leadName || `WhatsApp ${String(row.phoneNumber || '').slice(-4)}`,
      leadStatus: row.leadStatus || null,
      consentStatus: row.consentStatus || 'UNKNOWN',
      lastDirection: row.lastDirection,
      lastSenderType: row.lastSenderType,
      lastMessage: row.lastMessage,
      lastStatus: row.lastStatus,
      lastMessageAt: row.lastMessageAt,
      messageCount: parseInt(String(row.messageCount || '1'), 10),
      windowOpen: Boolean(
        row.lastInboundAt && Date.now() - new Date(row.lastInboundAt).getTime() <= 24 * 60 * 60 * 1000
      ),
    }));
  } catch (err: any) {
    console.warn('[WhatsAppChat] listWhatsAppConversations warning:', err?.message);
    return [];
  }
}
