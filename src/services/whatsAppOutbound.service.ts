import { sequelize } from '../config/database';
import { QueryTypes } from 'sequelize';
import { reconcileInboundTelemetry } from './whatsAppTelemetry.service';
import { getWhatsAppApiBaseUrl } from '../config/metaApiVersions';
import { logUsageEvent } from './usageCost.service';

export interface EnqueueWhatsAppParams {
  userId?: string;
  leadId?: string;
  phoneNumber: string;
  templateName: string;
  templateLanguage?: string;
  parameters?: any;
}

export interface SendNotificationParams {
  userId?: string;
  leadId?: string;
  phoneNumber: string;
  templateName?: string;
  templateLanguage?: string;
  text?: string;
  parameters?: any;
  skipChatRecord?: boolean;
  senderType?: 'ADMIN' | 'AI_BOT' | 'SYSTEM';
  chatBody?: string;
  chatMetadata?: any;
}

/**
 * Normalizes phone numbers to standard E.164 format (defaults to Indian +91 if 10 digits).
 */
export function normalizePhoneNumber(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let cleaned = String(raw).trim().replace(/[\s\-\(\)\.]/g, '');
  if (!cleaned) return null;

  // If 10-digit Indian number without country code
  if (/^\d{10}$/.test(cleaned)) {
    cleaned = `+91${cleaned}`;
  } else if (/^0\d{10}$/.test(cleaned)) {
    cleaned = `+91${cleaned.slice(1)}`;
  } else if (/^91\d{10}$/.test(cleaned)) {
    cleaned = `+${cleaned}`;
  } else if (!cleaned.startsWith('+')) {
    cleaned = `+${cleaned}`;
  }

  // Validate E.164 standard
  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Enqueue a message for WhatsApp dispatch with pre-validation and consent check.
 */
export async function enqueueWhatsAppMessage(params: EnqueueWhatsAppParams): Promise<string> {
  const phone = normalizePhoneNumber(params.phoneNumber);
  if (!phone) {
    throw new Error('INVALID_PHONE_NUMBER_FORMAT: Must be valid E.164');
  }

  // Pre-check consent
  const [consent] = await sequelize.query<{ status: string }>(
    `SELECT "status" FROM "WhatsAppConsentMaster" WHERE "phoneNumber" = :phone;`,
    { replacements: { phone }, type: QueryTypes.SELECT }
  );

  const initialStatus = consent && consent.status === 'OPTED_OUT' ? 'OPTED_OUT' : 'PENDING';

  const [rows]: any = await sequelize.query(
    `INSERT INTO "WhatsAppMessageQueue" (
       "id", "userId", "leadId", "phoneNumber", "templateName", "templateLanguage",
       "parameters", "status", "legalHold", "retryCount", "maxRetries", "createdAt", "updatedAt"
     ) VALUES (
       gen_random_uuid(), :userId, :leadId, :phone, :templateName, :templateLanguage,
       :parameters, :status, false, 0, 3, clock_timestamp(), clock_timestamp()
     )
     RETURNING "id";`,
    {
      replacements: {
        userId: params.userId || null,
        leadId: params.leadId || null,
        phone,
        templateName: params.templateName,
        templateLanguage:
          params.templateLanguage ||
          (params.templateName === 'hello_world'
            ? 'en_US'
            : (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim() || 'en_US'),
        parameters: JSON.stringify(params.parameters || {}),
        status: initialStatus,
      },
      type: QueryTypes.INSERT,
    }
  );

  return (rows as any)[0]?.id || '';
}

/**
 * Dispatches a single PENDING message from the queue.
 */
export async function dispatchPendingQueueItem(queueId: string): Promise<any> {
  const attemptId = crypto.randomUUID();

  // 1. Lock queue row and check status
  const [queue] = await sequelize.query<{
    id: string;
    phoneNumber: string;
    templateName: string;
    templateLanguage: string;
    parameters: any;
    status: string;
  }>(
    `SELECT "id", "phoneNumber", "templateName", "templateLanguage", "parameters", "status"
     FROM "WhatsAppMessageQueue"
     WHERE "id" = :queueId
     FOR UPDATE;`,
    { replacements: { queueId }, type: QueryTypes.SELECT }
  );

  if (!queue || queue.status !== 'PENDING') {
    return { skipped: true, reason: `Queue item not in PENDING status (current: ${queue?.status})` };
  }

  // 2. Pre-dispatch Consent Check
  const [consent] = await sequelize.query<{ status: string }>(
    `SELECT "status" FROM "WhatsAppConsentMaster" WHERE "phoneNumber" = :phone;`,
    { replacements: { phone: queue.phoneNumber }, type: QueryTypes.SELECT }
  );

  if (consent && consent.status === 'OPTED_OUT') {
    await sequelize.query(
      `UPDATE "WhatsAppMessageQueue" 
       SET "status" = 'OPTED_OUT', "updatedAt" = clock_timestamp() 
       WHERE "id" = :queueId;`,
      { replacements: { queueId }, type: QueryTypes.UPDATE }
    );
    return { skipped: true, reason: 'Recipient is OPTED_OUT' };
  }

  // 3. Mark SUBMITTED with dispatchAttemptId
  const [subRows, subCount]: any = await sequelize.query(
    `UPDATE "WhatsAppMessageQueue"
     SET "status" = 'SUBMITTED',
         "lastDispatchAttemptId" = :attemptId,
         "lastDispatchedAt" = clock_timestamp(),
         "updatedAt" = clock_timestamp()
     WHERE "id" = :queueId AND "status" = 'PENDING';`,
    { replacements: { queueId, attemptId }, type: QueryTypes.UPDATE }
  );

  if (subCount !== 1) {
    throw new Error('CONCURRENT_DISPATCH_CONFLICT');
  }

  const metaToken =
    process.env.WHATSAPP_ACCESS_TOKEN ||
    process.env.META_WHATSAPP_TOKEN ||
    process.env.META_SYSTEM_USER_TOKEN;
  const phoneNumberId =
    process.env.WHATSAPP_PHONE_NUMBER_ID ||
    process.env.META_PHONE_NUMBER_ID;

  // 4. HTTP Outbound Call to Meta Graph API
  if (metaToken && phoneNumberId) {
    try {
      const url = `${getWhatsAppApiBaseUrl()}/${phoneNumberId}/messages`;
      
      const resolveLang = (lang?: string | null) => {
        if (queue.templateName === 'hello_world') return lang || 'en_US';
        return lang || (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim() || 'en_US';
      };

      const isCustomText = queue.templateName === 'custom_text' && queue.parameters?.text;
      const buildPayload = (langCode: string) =>
        isCustomText
          ? {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: queue.phoneNumber.replace('+', ''),
              type: 'text',
              text: { preview_url: false, body: queue.parameters.text },
            }
          : {
              messaging_product: 'whatsapp',
              to: queue.phoneNumber.replace('+', ''),
              type: 'template',
              template: {
                name: queue.templateName || 'hello_world',
                language: { code: langCode },
                components: queue.parameters?.components || [],
              },
            };

      const attemptedLang = resolveLang(queue.templateLanguage);
      const sendToMeta = async (langCode: string) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${metaToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(buildPayload(langCode)),
          signal: AbortSignal.timeout(10000), // 10s timeout
        });
        const json: any = await res.json();
        return { res, json };
      };

      let { res: response, json: data } = await sendToMeta(attemptedLang);

      // Meta error #132001 means the template exists under a different English translation code ('en' vs 'en_US')
      if (!response.ok && !isCustomText && Number(data?.error?.code) === 132001) {
        const alternateLang = attemptedLang === 'en' ? 'en_US' : attemptedLang === 'en_US' ? 'en' : null;
        if (alternateLang) {
          console.warn(
            `⚠️ [WhatsApp] Template "${queue.templateName}" not found for "${attemptedLang}" (#132001). Retrying with "${alternateLang}"...`
          );
          const retry = await sendToMeta(alternateLang);
          response = retry.res;
          data = retry.json;
          if (response.ok) {
            sequelize.query(
              `UPDATE "WhatsAppMessageQueue" SET "templateLanguage" = :alternateLang WHERE "id" = :queueId;`,
              { replacements: { queueId, alternateLang }, type: QueryTypes.UPDATE }
            ).catch(() => {});
          }
        }
      }

      if (response.ok && data.messages && data.messages[0]?.id) {
        const wamid = data.messages[0].id;
        logUsageEvent({
          integrationName: 'whatsapp',
          eventType: isCustomText ? 'outbound_service_reply' : 'outbound_template',
          unitsUsed: 1,
          costInr: isCustomText ? 0 : 0.78,
          metadata: { queueId, wamid, templateName: queue.templateName },
        }).catch(() => {});

        sequelize.query(
          `UPDATE "WhatsAppChatMessages" SET "status" = 'SENT', "wamid" = :wamid WHERE "queueId" = :queueId;`,
          { replacements: { queueId, wamid }, type: QueryTypes.UPDATE }
        ).catch(() => {});

        // Reconcile immediate HTTP 200 success
        return await reconcileInboundTelemetry(queueId, wamid, 'HTTP_200', attemptId);
      } else {
        // Meta Graph API error (4xx)
        const errMsg = JSON.stringify(data.error || data);
        await sequelize.query(
          `UPDATE "WhatsAppMessageQueue"
           SET "status" = 'FAILED',
               "lastError" = :errMsg,
               "failedAt" = clock_timestamp(),
               "updatedAt" = clock_timestamp()
           WHERE "id" = :queueId AND "status" = 'SUBMITTED';`,
          { replacements: { queueId, errMsg }, type: QueryTypes.UPDATE }
        );
        sequelize.query(
          `UPDATE "WhatsAppChatMessages" SET "status" = 'FAILED' WHERE "queueId" = :queueId;`,
          { replacements: { queueId }, type: QueryTypes.UPDATE }
        ).catch(() => {});
        console.warn('⚠️ [Meta API Error]:', data.error?.message || errMsg);
        return { success: false, error: data.error };
      }
    } catch (err: any) {
      // Network timeout / connection error -> UNKNOWN_TRANSIT (awaits recovery or late HTTP/webhook)
      await sequelize.query(
        `UPDATE "WhatsAppMessageQueue"
         SET "status" = 'UNKNOWN_TRANSIT',
             "lastError" = :err,
             "updatedAt" = clock_timestamp()
         WHERE "id" = :queueId AND "status" = 'SUBMITTED';`,
        { replacements: { queueId, err: err.message }, type: QueryTypes.UPDATE }
      );
      return { inTransit: true, note: 'Moved to UNKNOWN_TRANSIT due to network timeout' };
    }
  } else {
    // When credentials are not configured in environment
    const unconfiguredMsg = 'WhatsApp credentials (WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID) not configured in environment';
    await sequelize.query(
      `UPDATE "WhatsAppMessageQueue"
       SET "status" = 'FAILED',
           "lastError" = :unconfiguredMsg,
           "failedAt" = clock_timestamp(),
           "updatedAt" = clock_timestamp()
       WHERE "id" = :queueId AND "status" = 'SUBMITTED';`,
      { replacements: { queueId, unconfiguredMsg }, type: QueryTypes.UPDATE }
    );
    return {
      success: false,
      notConfigured: true,
      error: unconfiguredMsg,
    };
  }
}

/**
 * High-level helper to trigger a non-blocking WhatsApp notification from any controller.
 * Safe and decoupled: Errors are logged but will NEVER fail the calling controller.
 */
export async function sendWhatsAppNotification(
  params: SendNotificationParams
): Promise<{ success: boolean; queueId?: string; error?: string }> {
  try {
    const normalizedPhone = normalizePhoneNumber(params.phoneNumber);
    if (!normalizedPhone) {
      return { success: false, error: 'INVALID_PHONE_NUMBER' };
    }

    const templateName = params.templateName || (params.text ? 'custom_text' : 'hello_world');
    const queueId = await enqueueWhatsAppMessage({
      userId: params.userId,
      leadId: params.leadId,
      phoneNumber: normalizedPhone,
      templateName,
      templateLanguage:
        params.templateLanguage ||
        (templateName === 'hello_world'
          ? 'en_US'
          : (process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US').trim() || 'en_US'),
      parameters: {
        ...(params.parameters || {}),
        text: params.text,
      },
    });

    if (queueId) {
      if (!params.skipChatRecord) {
        const chatBody = params.chatBody || params.text || `[Template: ${templateName}]`;
        try {
          const chatMod = await import('./whatsAppChat.service');
          await chatMod.recordWhatsAppChatMessage({
            leadId: params.leadId || null,
            userId: params.userId || null,
            phoneNumber: normalizedPhone,
            direction: 'OUTBOUND',
            senderType: params.senderType || 'SYSTEM',
            messageType: params.text ? 'TEXT' : 'TEMPLATE',
            templateName,
            body: chatBody,
            queueId,
            status: 'QUEUED',
            metadata: params.chatMetadata || {},
          });
        } catch {
          // Non-blocking chat persistence
        }
      }

      // Trigger dispatch asynchronously without blocking calling process
      dispatchPendingQueueItem(queueId).catch((err) => {
        console.warn('⚠️ [WhatsApp Outbound Dispatch Note]:', err?.message);
      });
      return { success: true, queueId };
    }
    return { success: false, error: 'FAILED_TO_ENQUEUE' };
  } catch (err: any) {
    console.warn('⚠️ [WhatsApp Notification Error]:', err?.message);
    return { success: false, error: err?.message };
  }
}
