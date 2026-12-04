import { Request, Response } from 'express';
import { computeCanonicalSemanticIdentity, verifyMetaWebhookSignature } from '../utils/whatsAppCanonical.util';
import { intakeWebhookPayload } from '../services/whatsAppReceipt.service';
import { processConsentEvent } from '../services/whatsAppConsent.service';
import { reconcileInboundTelemetry } from '../services/whatsAppTelemetry.service';
import { handleInboundWhatsAppMessage, handleCoexistenceEchoMessage } from '../services/whatsAppChat.service';
import { sequelize } from '../config/database';
import { QueryTypes } from 'sequelize';

/**
 * Meta WhatsApp Cloud API Webhook Controller
 */

export async function verifyWebhook(req: Request, res: Response): Promise<void> {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const expectedToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;

  if (!expectedToken) {
    console.warn('[WhatsApp Webhook] WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured in environment.');
    res.status(500).json({ error: 'VERIFY_TOKEN_NOT_CONFIGURED' });
    return;
  }

  if (mode === 'subscribe' && token === expectedToken) {
    console.log('[WhatsApp Webhook] Challenge verified successfully.');
    res.status(200).send(challenge);
  } else {
    console.warn('[WhatsApp Webhook] Verification token mismatch or invalid mode.');
    res.status(403).json({ error: 'FORBIDDEN_INVALID_VERIFY_TOKEN' });
  }
}

export async function handleWebhook(req: Request, res: Response): Promise<void> {
  const appSecret = process.env.META_APP_SECRET;
  const signature = req.headers['x-hub-signature-256'] as string | undefined;

  // Strict HMAC signature verification using unmodified raw request body
  if (appSecret) {
    if (!signature) {
      console.warn('[WhatsApp Webhook] Missing x-hub-signature-256 header.');
      res.status(401).json({ error: 'MISSING_SIGNATURE' });
      return;
    }
    const rawBody = (req as any).rawBody || JSON.stringify(req.body);
    const isValid = verifyMetaWebhookSignature(rawBody, signature, appSecret);
    if (!isValid) {
      console.warn('[WhatsApp Webhook] Signature verification failed.');
      res.status(401).json({ error: 'INVALID_SIGNATURE' });
      return;
    }
  }

  // Always respond 200 OK immediately to Meta
  res.status(200).json({ status: 'EVENT_RECEIVED' });

  // Process entries asynchronously in the background
  const body = req.body;
  if (!body || body.object !== 'whatsapp_business_account' || !body.entry) {
    return;
  }

  try {
    for (const entry of body.entry) {
      for (const change of entry.changes || []) {
        const val = change.value;
        if (!val) continue;

        // 1. Process Delivery Status Updates
        if (val.statuses && Array.isArray(val.statuses)) {
          for (const statusObj of val.statuses) {
            const wamid = statusObj.id;
            const status = statusObj.status; // 'sent', 'delivered', 'read', 'failed'
            const recipient = statusObj.recipient_id;
            const timestamp = statusObj.timestamp;
            const err = statusObj.errors && statusObj.errors[0];

            try {
              const { sha256: semanticEventId } = computeCanonicalSemanticIdentity(
                wamid,
                status,
                recipient,
                timestamp,
                err?.code,
                err?.title || err?.message
              );

              // Step A: Intake into receipts table
              const intake = await intakeWebhookPayload(semanticEventId, statusObj);
              if (intake.isDuplicate) {
                continue; // Skip duplicate processing
              }

              // Step B: Reconcile with operational queue if matching WAMID or Registry exists
              const [reg] = await sequelize.query<{ operationalQueueId: string }>(
                `SELECT "operationalQueueId" FROM "WhatsAppWamidRegistry" WHERE "wamid" = :wamid;`,
                { replacements: { wamid }, type: QueryTypes.SELECT }
              );

              let targetQueueId = reg?.operationalQueueId;

              // If not found in registry, search queue by wamid or fallback lookup
              if (!targetQueueId) {
                const [qRow] = await sequelize.query<{ id: string }>(
                  `SELECT "id" FROM "WhatsAppMessageQueue" WHERE "wamid" = :wamid LIMIT 1;`,
                  { replacements: { wamid }, type: QueryTypes.SELECT }
                );
                targetQueueId = qRow?.id;
              }

              if (targetQueueId) {
                let eventType: 'WEBHOOK_SENT' | 'WEBHOOK_DELIVERED' | 'WEBHOOK_READ' | 'WEBHOOK_FAILED' = 'WEBHOOK_SENT';
                if (status === 'delivered') eventType = 'WEBHOOK_DELIVERED';
                else if (status === 'read') eventType = 'WEBHOOK_READ';
                else if (status === 'failed') eventType = 'WEBHOOK_FAILED';

                await reconcileInboundTelemetry(targetQueueId, wamid, eventType, undefined, err);
                const msgStatus =
                  status === 'delivered' ? 'DELIVERED' : status === 'read' ? 'READ' : status === 'failed' ? 'FAILED' : 'SENT';
                sequelize.query(
                  `UPDATE "WhatsAppChatMessages" SET "status" = :msgStatus WHERE "wamid" = :wamid OR "queueId" = :targetQueueId;`,
                  { replacements: { msgStatus, wamid, targetQueueId }, type: QueryTypes.UPDATE }
                ).catch(() => {});
              }
            } catch (statusErr: any) {
              console.warn('[Webhook Status Process Note]:', statusErr.message);
            }
          }
        }

        // 2. Process Inbound Messages (Compliance STOP/START + AI Auto-Responder + Inbox Persistence)
        if (val.messages && Array.isArray(val.messages)) {
          const contacts: any[] = Array.isArray(val.contacts) ? val.contacts : [];
          for (const msg of val.messages) {
            const from = msg.from; // Phone number
            const rawText =
              msg.text?.body?.trim() ||
              msg.button?.text?.trim() ||
              msg.interactive?.button_reply?.title?.trim() ||
              msg.interactive?.list_reply?.title?.trim() ||
              '';
            const upperText = rawText.toUpperCase();
            const timestamp = msg.timestamp ? parseInt(msg.timestamp, 10) : undefined;
            const messageId = msg.id;
            const contactProfile = contacts.find((c: any) => c.wa_id === from)?.profile?.name;

            if (from && rawText) {
              const formattedPhone = from.startsWith('+') ? from : `+${from}`;
              if (upperText === 'STOP' || upperText === 'UNSUBSCRIBE') {
                await processConsentEvent({
                  rawPhone: formattedPhone,
                  eventType: 'STOP',
                  actor: { type: 'USER' },
                  metaMessageTimestamp: timestamp,
                  providerEventId: messageId,
                });
                console.log(`🛑 User express STOP recorded for ${formattedPhone}`);
              } else if (upperText === 'START' || upperText === 'SUBSCRIBE' || upperText === 'OPTIN') {
                await processConsentEvent({
                  rawPhone: formattedPhone,
                  eventType: 'START',
                  actor: { type: 'USER' },
                  metaMessageTimestamp: timestamp,
                  providerEventId: messageId,
                });
                console.log(`✅ User express START re-opt-in recorded for ${formattedPhone}`);
              }

              // Persist inbound message in CRM WhatsApp thread & trigger Gemini AI auto-reply (skips STOP/START & opted-out users)
              await handleInboundWhatsAppMessage({
                rawPhone: formattedPhone,
                inboundText: rawText,
                messageId,
                senderName: contactProfile,
                timestamp,
              }).catch((inErr: any) => console.warn('[Webhook Inbound Chat Note]:', inErr?.message));
            }
          }
        }

        // 3. Process Coexistence Business App Echoes (messages replied manually from phone app)
        if (val.message_echoes && Array.isArray(val.message_echoes)) {
          for (const echo of val.message_echoes) {
            const to = echo.to;
            const echoText = echo.text?.body?.trim() || '';
            if (to && echoText) {
              const formattedTo = to.startsWith('+') ? to : `+${to}`;
              await handleCoexistenceEchoMessage({
                toPhone: formattedTo,
                bodyText: echoText,
                messageId: echo.id,
              }).catch(() => {});
            }
          }
        }
      }
    }
  } catch (err: any) {
    console.error('⚠️ [Webhook Error]:', err.message);
  }
}
