import { sequelize } from '../config/database';
import { QueryTypes, Transaction } from 'sequelize';

export interface ReconciliationResult {
  queueId: string;
  status: string;
  applied: boolean;
  actionTaken: 'REJECTED' | 'APPLIED_TRANSITION' | 'IDEMPOTENT_NOOP' | 'MONOTONIC_PRESERVED' | 'AUDIT_LOGGED';
  note: string;
}

/**
 * Authoritative Telemetry Reconciler:
 * Maps incoming HTTP responses and Meta webhook delivery events onto the 13-state machine,
 * enforcing monotonic delivery, conditional registry ownership, and audit trail integrity.
 */
export async function reconcileInboundTelemetry(
  queueId: string,
  incomingWamid: string,
  eventType: 'HTTP_200' | 'WEBHOOK_SENT' | 'WEBHOOK_DELIVERED' | 'WEBHOOK_READ' | 'WEBHOOK_FAILED',
  dispatchAttemptId?: string,
  errorPayload?: any
): Promise<ReconciliationResult> {
  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    // 1. Lock Queue Row FIRST
    const [queue] = await sequelize.query<{
      id: string;
      status: string;
      wamid: string | null;
      lastDispatchAttemptId: string | null;
    }>(
      `SELECT "id", "status", "wamid", "lastDispatchAttemptId" 
       FROM "WhatsAppMessageQueue" 
       WHERE "id" = :queueId 
       FOR UPDATE;`,
      { replacements: { queueId }, type: QueryTypes.SELECT, transaction: t }
    );
    if (!queue) throw new Error('QUEUE_RECORD_NOT_FOUND');

    // 2. Strict PENDING Rejection: An un-dispatched message must NEVER accept telemetry
    if (queue.status === 'PENDING') {
      await sequelize.query(
        `INSERT INTO "WhatsAppAdminAuditLog" ("id", "queueId", "action", "details", "createdAt")
         VALUES (gen_random_uuid(), :queueId, 'CRITICAL_TELEMETRY_BEFORE_DISPATCH', :details, clock_timestamp());`,
        {
          replacements: { queueId, details: JSON.stringify({ incomingWamid, eventType, errorPayload }) },
          type: QueryTypes.INSERT,
          transaction: t,
        }
      );
      return { queueId, status: 'PENDING', applied: false, actionTaken: 'REJECTED', note: 'Rejected: message has not been dispatched' };
    }

    // 3. Dispatch Attempt Validation for outbound HTTP 200
    if (eventType === 'HTTP_200') {
      if (!dispatchAttemptId || queue.lastDispatchAttemptId !== dispatchAttemptId) {
        throw new Error(`DISPATCH_ATTEMPT_STALE: Expected ${queue.lastDispatchAttemptId}, received ${dispatchAttemptId}`);
      }
    }

    // 4. WAMID Consistency Check
    if (queue.wamid && queue.wamid !== incomingWamid) {
      throw new Error(`WAMID_IMMUTABLE_MISMATCH: Queue bound to ${queue.wamid}, incoming is ${incomingWamid}`);
    }

    // 5. Handling Terminal / Audit-Only States
    const terminalStates = [
      'ADMIN_RESOLVED', 'CANCELLED', 'OPTED_OUT', 'FAILED',
      'FAILED_EXPIRED', 'FAILED_DELIVERY_TIMEOUT', 'FAILED_UNCONFIRMED_TRANSIT'
    ];
    if (terminalStates.includes(queue.status)) {
      if (queue.wamid === incomingWamid) {
        const [reg] = await sequelize.query<{ queueId: string }>(
          `SELECT "operationalQueueId" AS "queueId" FROM "WhatsAppWamidRegistry" WHERE "wamid" = :wamid FOR SHARE;`,
          { replacements: { wamid: incomingWamid }, type: QueryTypes.SELECT, transaction: t }
        );
        if (reg && reg.queueId !== queueId) {
          throw new Error('WAMID_OWNERSHIP_CONFLICT_ON_TERMINAL');
        }
      }
      await sequelize.query(
        `INSERT INTO "WhatsAppAdminAuditLog" ("id", "queueId", "action", "details", "createdAt")
         VALUES (gen_random_uuid(), :queueId, :action, :details, clock_timestamp());`,
        {
          replacements: {
            queueId,
            action: `LATE_TELEMETRY_${eventType}_IN_${queue.status}`,
            details: JSON.stringify({ incomingWamid, eventType, errorPayload }),
          },
          type: QueryTypes.INSERT,
          transaction: t,
        }
      );
      return { queueId, status: queue.status, applied: false, actionTaken: 'AUDIT_LOGGED', note: `Preserved ${queue.status}; telemetry recorded in audit log` };
    }

    // 6. Monotonic Delivery Progression Checks
    if (queue.status === 'READ') {
      return { queueId, status: 'READ', applied: false, actionTaken: 'IDEMPOTENT_NOOP', note: 'Terminal READ state preserved' };
    }
    if (queue.status === 'DELIVERED') {
      if (['HTTP_200', 'WEBHOOK_SENT', 'WEBHOOK_DELIVERED'].includes(eventType)) {
        return { queueId, status: 'DELIVERED', applied: false, actionTaken: 'MONOTONIC_PRESERVED', note: 'Monotonic progression preserved' };
      }
      if (eventType === 'WEBHOOK_FAILED') {
        await sequelize.query(
          `INSERT INTO "WhatsAppAdminAuditLog" ("id", "queueId", "action", "details", "createdAt")
           VALUES (gen_random_uuid(), :queueId, 'OUT_OF_ORDER_FAILED_TELEMETRY', :details, clock_timestamp());`,
          {
            replacements: { queueId, details: JSON.stringify({ incomingWamid, errorPayload }) },
            type: QueryTypes.INSERT,
            transaction: t,
          }
        );
        return { queueId, status: 'DELIVERED', applied: false, actionTaken: 'MONOTONIC_PRESERVED', note: 'Out-of-order failure rejected: message already DELIVERED' };
      }
    }

    // 7. Determine Target State and Registry Claim Policy
    let targetStatus = queue.status;
    let shouldClaimRegistry = false;

    if (eventType === 'WEBHOOK_READ') {
      targetStatus = 'READ';
      shouldClaimRegistry = true;
    } else if (eventType === 'WEBHOOK_DELIVERED') {
      targetStatus = 'DELIVERED';
      shouldClaimRegistry = true;
    } else if (['HTTP_200', 'WEBHOOK_SENT'].includes(eventType)) {
      if (queue.status === 'SUBMITTED' || queue.status === 'UNKNOWN_TRANSIT') {
        targetStatus = 'SENT';
      }
      shouldClaimRegistry = true;
    } else if (eventType === 'WEBHOOK_FAILED') {
      if (queue.status !== 'DELIVERED' && queue.status !== 'READ') {
        targetStatus = 'FAILED';
      }
      // Failure events NEVER claim ownership in the active registry
      shouldClaimRegistry = false;
    }

    // 8. CONDITIONAL Registry Claim (Only for active success/delivery progressions)
    if (shouldClaimRegistry) {
      const effectiveAttemptId = dispatchAttemptId || queue.lastDispatchAttemptId || null;
      await sequelize.query(
        `INSERT INTO "WhatsAppWamidRegistry" ("wamid", "operationalQueueId", "dispatchAttemptId", "registeredAt")
         VALUES (:wamid, :queueId, :attemptId, clock_timestamp())
         ON CONFLICT ("wamid") DO NOTHING;`,
        { replacements: { wamid: incomingWamid, queueId, attemptId: effectiveAttemptId }, type: QueryTypes.INSERT, transaction: t }
      );

      const [reg] = await sequelize.query<{ queueId: string }>(
        `SELECT "operationalQueueId" AS "queueId" FROM "WhatsAppWamidRegistry" WHERE "wamid" = :wamid FOR SHARE;`,
        { replacements: { wamid: incomingWamid }, type: QueryTypes.SELECT, transaction: t }
      );
      if (!reg || reg.queueId !== queueId) {
        throw new Error(`WAMID_OWNERSHIP_CONFLICT: WAMID ${incomingWamid} is owned by queue ${reg?.queueId}`);
      }
    }

    // 9. Check if Idempotent No-Op
    if (queue.status === targetStatus && queue.wamid === incomingWamid) {
      return { queueId, status: queue.status, applied: false, actionTaken: 'IDEMPOTENT_NOOP', note: 'Already in target status' };
    }

    // 10. Execute State Mutation and Verify Affected Row Count
    const [updRows, updCount]: any = await sequelize.query(
      `UPDATE "WhatsAppMessageQueue"
       SET "status" = :targetStatus,
           "wamid" = CASE WHEN :shouldBindWamid = TRUE THEN :wamid ELSE "wamid" END,
           "deliveredAt" = CASE WHEN :targetStatus = 'DELIVERED' AND "deliveredAt" IS NULL THEN clock_timestamp() ELSE "deliveredAt" END,
           "readAt" = CASE WHEN :targetStatus = 'READ' AND "readAt" IS NULL THEN clock_timestamp() ELSE "readAt" END,
           "failedAt" = CASE WHEN :targetStatus = 'FAILED' AND "failedAt" IS NULL THEN clock_timestamp() ELSE "failedAt" END,
           "lastError" = CASE WHEN :targetStatus = 'FAILED' THEN :err ELSE "lastError" END,
           "updatedAt" = clock_timestamp()
       WHERE "id" = :queueId;`,
      {
        replacements: {
          queueId,
          targetStatus,
          shouldBindWamid: shouldClaimRegistry,
          wamid: incomingWamid,
          err: errorPayload ? JSON.stringify(errorPayload) : null,
        },
        type: QueryTypes.UPDATE,
        transaction: t,
      }
    );

    if (updCount !== 1) {
      throw new Error(`STATE_TRANSITION_FAILED: Expected 1 updated row, observed ${updCount}`);
    }

    return {
      queueId,
      status: targetStatus,
      applied: true,
      actionTaken: 'APPLIED_TRANSITION',
      note: `Transitioned from ${queue.status} to ${targetStatus}`,
    };
  });
}
