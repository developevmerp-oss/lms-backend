import { sequelize } from '../config/database';
import { QueryTypes, Transaction } from 'sequelize';

export interface ConsentDecision {
  recorded: boolean;
  decision:
    | 'APPLIED'
    | 'REJECTED_STALE'
    | 'REJECTED_PRECEDENCE'
    | 'REJECTED_USER_OPTOUT_DOMINANCE'
    | 'INVALID_EVIDENCE'
    | 'INVALID_TIMESTAMP_WINDOW'
    | 'DUPLICATE'
    | 'INVALID_FORMAT';
  masterStatus: string;
  ledgerId?: string;
  reason?: string;
}

export async function processConsentEvent(params: {
  rawPhone: string;
  eventType: 'START' | 'STOP' | 'WEB_OPT_IN' | 'ADMIN_OPT_IN' | 'ADMIN_OPT_OUT';
  actor: { type: 'USER' | 'ADMIN' | 'SYSTEM'; trustedUserId?: string };
  metaMessageTimestamp?: number;
  webSubmissionTimestamp?: Date;
  otpEvidence?: { verified: boolean; verificationId: string };
  adminJustification?: string;
  legalConsentRef?: string;
  providerEventId?: string;
}): Promise<ConsentDecision> {
  const { rawPhone, eventType, actor, metaMessageTimestamp, webSubmissionTimestamp, otpEvidence, adminJustification, legalConsentRef, providerEventId } = params;

  // 1. Strict E.164 Normalization
  const phone = rawPhone.trim().replace(/[\s\-\(\)]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    return { recorded: false, decision: 'INVALID_FORMAT', masterStatus: 'UNKNOWN', reason: 'Phone must be valid E.164 format' };
  }

  // 2. Event-Specific Timestamp & Evidence Verification
  let effectiveEventTime: Date;
  if (['START', 'STOP'].includes(eventType)) {
    if (!metaMessageTimestamp || metaMessageTimestamp < 1577836800 || metaMessageTimestamp > 4102444800) {
      return { recorded: false, decision: 'INVALID_TIMESTAMP_WINDOW', masterStatus: 'UNKNOWN', reason: 'Provider timestamp outside valid 2020-2100 range' };
    }
    effectiveEventTime = new Date(metaMessageTimestamp * 1000);
  } else if (eventType === 'WEB_OPT_IN') {
    if (!otpEvidence || !otpEvidence.verified || !otpEvidence.verificationId) {
      return { recorded: false, decision: 'INVALID_EVIDENCE', masterStatus: 'UNKNOWN', reason: 'WEB_OPT_IN requires verified OTP evidence' };
    }
    if (!webSubmissionTimestamp) {
      return { recorded: false, decision: 'INVALID_TIMESTAMP_WINDOW', masterStatus: 'UNKNOWN', reason: 'WEB_OPT_IN requires submission timestamp' };
    }
    const now = Date.now();
    const subTime = webSubmissionTimestamp.getTime();
    if (subTime < now - 300000 || subTime > now + 60000) {
      return { recorded: false, decision: 'INVALID_TIMESTAMP_WINDOW', masterStatus: 'UNKNOWN', reason: 'WEB_OPT_IN submission timestamp outside [-300s, +60s] window' };
    }
    effectiveEventTime = webSubmissionTimestamp;
  } else {
    // Admin actions will obtain database-authoritative clock_timestamp() inside the transaction
    effectiveEventTime = new Date();
  }

  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    // 3. Admin Identity Validation & Database Clock
    if (actor.type === 'ADMIN') {
      if (!actor.trustedUserId || !adminJustification) {
        throw new Error('ADMIN_CONSENT_REQUIRES_TRUSTED_USER_AND_JUSTIFICATION');
      }
      const [adminRow] = await sequelize.query<{ id: string }>(
        `SELECT "id" FROM "Users" WHERE "id" = :adminId AND "role" = 'admin' FOR UPDATE;`,
        { replacements: { adminId: actor.trustedUserId }, type: QueryTypes.SELECT, transaction: t }
      );
      if (!adminRow) throw new Error('AUTHENTICATED_ADMIN_NOT_FOUND_OR_REVOKED');

      // Authoritative DB timestamp
      const [timeRes] = await sequelize.query<{ dbTime: Date }>(
        `SELECT clock_timestamp() AS "dbTime";`,
        { type: QueryTypes.SELECT, transaction: t }
      );
      effectiveEventTime = new Date(timeRes.dbTime);
    }

    // 4. Atomic Provider-Event Idempotency Check
    if (providerEventId) {
      const [semRows, semCount]: any = await sequelize.query(
        `INSERT INTO "WhatsAppSemanticEvents" ("semanticEventId", "eventType", "createdAt")
         VALUES (:eventId, 'CONSENT', clock_timestamp())
         ON CONFLICT ("semanticEventId") DO NOTHING
         RETURNING "semanticEventId";`,
        { replacements: { eventId: providerEventId }, type: QueryTypes.INSERT, transaction: t }
      );
      if (semCount === 0) {
        const [cur] = await sequelize.query<{ status: string }>(
          `SELECT "status" FROM "WhatsAppConsentMaster" WHERE "phoneNumber" = :phone;`,
          { replacements: { phone }, type: QueryTypes.SELECT, transaction: t }
        );
        return { recorded: true, decision: 'DUPLICATE', masterStatus: cur ? cur.status : 'OPTED_OUT', reason: 'Provider event already processed' };
      }
    }

    // 5. Namespaced Advisory Lock per Phone (0x5741434F = 'WACO')
    await sequelize.query(
      `SELECT pg_advisory_xact_lock((x'5741434F'::BIGINT << 32) | (hashtext(:phone)::BIGINT & 4294967295::BIGINT));`,
      { replacements: { phone }, transaction: t }
    );

    // 6. Query Current Master Record
    const [master] = await sequelize.query<{
      status: string;
      lastEventType: string;
      lastEventTimestamp: Date;
    }>(
      `SELECT "status", "lastEventType", "lastEventTimestamp"
       FROM "WhatsAppConsentMaster"
       WHERE "phoneNumber" = :phone
       FOR UPDATE;`,
      { replacements: { phone }, type: QueryTypes.SELECT, transaction: t }
    );

    let decision: ConsentDecision['decision'] = 'APPLIED';
    let rejectionReason: string | undefined;
    const incomingUnix = Math.floor(effectiveEventTime.getTime() / 1000);

    if (master) {
      const masterUnix = Math.floor(new Date(master.lastEventTimestamp).getTime() / 1000);

      // Rule: User STOP Dominance Over Admin Override (requires verified legal evidence)
      if (eventType === 'ADMIN_OPT_IN' && master.lastEventType === 'STOP') {
        if (!legalConsentRef) {
          decision = 'REJECTED_USER_OPTOUT_DOMINANCE';
          rejectionReason = 'Cannot override user STOP without verifiable legalConsentRef evidence';
        } else {
          // Verify evidence record
          const [evidence] = await sequelize.query<{
            id: string;
            phoneNumber: string;
            status: string;
            collectedAt: Date;
            documentSha256: string;
          }>(
            `SELECT "id", "phoneNumber", "status", "collectedAt", "documentSha256"
             FROM "WhatsAppConsentEvidence"
             WHERE "id" = :evidenceId
             FOR SHARE;`,
            { replacements: { evidenceId: legalConsentRef }, type: QueryTypes.SELECT, transaction: t }
          );

          if (!evidence) {
            decision = 'REJECTED_USER_OPTOUT_DOMINANCE';
            rejectionReason = 'Legal consent evidence record not found';
          } else if (evidence.phoneNumber !== phone) {
            decision = 'REJECTED_USER_OPTOUT_DOMINANCE';
            rejectionReason = 'Consent evidence phone number does not match target recipient';
          } else if (evidence.status !== 'VALID') {
            decision = 'REJECTED_USER_OPTOUT_DOMINANCE';
            rejectionReason = `Consent evidence is not VALID (current status: ${evidence.status})`;
          } else if (new Date(evidence.collectedAt).getTime() <= new Date(master.lastEventTimestamp).getTime()) {
            decision = 'REJECTED_USER_OPTOUT_DOMINANCE';
            rejectionReason = 'Consent evidence collectedAt timestamp predates user STOP';
          }
        }
      }

      if (decision === 'APPLIED') {
        if (incomingUnix < masterUnix) {
          decision = 'REJECTED_STALE';
          rejectionReason = `Event timestamp ${incomingUnix} is older than master ${masterUnix}`;
        } else if (incomingUnix === masterUnix) {
          // Precedence Lattice on equal timestamp
          const ranks: Record<string, number> = { ADMIN_OPT_OUT: 50, STOP: 40, ADMIN_OPT_IN: 30, START: 20, WEB_OPT_IN: 10 };
          if ((ranks[eventType] || 0) <= (ranks[master.lastEventType] || 0)) {
            decision = 'REJECTED_PRECEDENCE';
            rejectionReason = `Equal timestamp precedence: ${eventType} cannot override ${master.lastEventType}`;
          }
        }
      }
    }

    // 7. Insert Immutable Ledger Record
    const ledgerId = crypto.randomUUID();
    await sequelize.query(
      `INSERT INTO "WhatsAppConsentLedger" (
         "id", "phoneNumber", "eventType", "actorType", "actorId", "justification",
         "eventTimestamp", "processingStatus", "rejectionReason", "createdAt"
       ) VALUES (
         :ledgerId, :phone, :eventType, :actorType, :actorId, :justification,
         :ts, :decision, :rejectionReason, clock_timestamp()
       );`,
      {
        replacements: {
          ledgerId,
          phone,
          eventType,
          actorType: actor.type,
          actorId: actor.trustedUserId || null,
          justification: adminJustification || legalConsentRef || (otpEvidence ? `OTP:${otpEvidence.verificationId}` : null),
          ts: effectiveEventTime,
          decision,
          rejectionReason: rejectionReason || null,
        },
        type: QueryTypes.INSERT,
        transaction: t,
      }
    );

    let finalStatus = master ? master.status : (['STOP', 'ADMIN_OPT_OUT'].includes(eventType) ? 'OPTED_OUT' : 'OPTED_IN');

    // 8. Conditional Master Update
    if (decision === 'APPLIED') {
      finalStatus = ['STOP', 'ADMIN_OPT_OUT'].includes(eventType) ? 'OPTED_OUT' : 'OPTED_IN';
      const [uRows, uCount]: any = await sequelize.query(
        `INSERT INTO "WhatsAppConsentMaster" (
           "phoneNumber", "status", "lastEventType", "lastEventTimestamp",
           "lastAdminUserId", "lastAdminReason", "lastAdminActionAt", "lastAdminEventType", "updatedAt"
         ) VALUES (
           :phone, :status, :eventType, :ts,
           :adminId, :justification, CASE WHEN :actorType = 'ADMIN' THEN clock_timestamp() ELSE NULL END,
           CASE WHEN :actorType = 'ADMIN' THEN :eventType ELSE NULL END, clock_timestamp()
         )
         ON CONFLICT ("phoneNumber") DO UPDATE SET
           "status" = EXCLUDED."status",
           "lastEventType" = EXCLUDED."lastEventType",
           "lastEventTimestamp" = EXCLUDED."lastEventTimestamp",
           "lastAdminUserId" = COALESCE(EXCLUDED."lastAdminUserId", "WhatsAppConsentMaster"."lastAdminUserId"),
           "lastAdminReason" = COALESCE(EXCLUDED."lastAdminReason", "WhatsAppConsentMaster"."lastAdminReason"),
           "lastAdminActionAt" = COALESCE(EXCLUDED."lastAdminActionAt", "WhatsAppConsentMaster"."lastAdminActionAt"),
           "lastAdminEventType" = COALESCE(EXCLUDED."lastAdminEventType", "WhatsAppConsentMaster"."lastAdminEventType"),
           "updatedAt" = clock_timestamp();`,
        {
          replacements: {
            phone,
            status: finalStatus,
            eventType,
            ts: effectiveEventTime,
            adminId: actor.type === 'ADMIN' ? actor.trustedUserId : null,
            justification: adminJustification || legalConsentRef || null,
            actorType: actor.type,
          },
          type: QueryTypes.INSERT,
          transaction: t,
        }
      );
      if (uCount !== 1) throw new Error('CONSENT_MASTER_UPSERT_FAILED');
    }

    return { recorded: true, decision, masterStatus: finalStatus, ledgerId, reason: rejectionReason };
  });
}
