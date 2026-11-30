import { sequelize } from '../config/database';
import { QueryTypes, Transaction } from 'sequelize';

/**
 * Administrative operations on WhatsApp Message Queue, Legal Holds, and Auditing.
 */

export async function cancelPreDispatch(queueId: string, adminId: string, reason: string): Promise<boolean> {
  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    // Lock and update only if PENDING
    const [rows, rowCount]: any = await sequelize.query(
      `UPDATE "WhatsAppMessageQueue"
       SET "status" = 'CANCELLED',
           "lastAdminUserId" = :adminId,
           "lastAdminReason" = :reason,
           "lastAdminActionAt" = clock_timestamp(),
           "updatedAt" = clock_timestamp()
       WHERE "id" = :queueId AND "status" = 'PENDING'
       RETURNING "id";`,
      { replacements: { queueId, adminId, reason }, type: QueryTypes.UPDATE, transaction: t }
    );

    if (rowCount !== 1) {
      throw new Error('CANNOT_CANCEL: Message is not in PENDING status');
    }

    // Insert audit record
    await sequelize.query(
      `INSERT INTO "WhatsAppAdminAuditLog" ("id", "queueId", "action", "adminUserId", "details", "createdAt")
       VALUES (gen_random_uuid(), :queueId, 'CANCEL_PRE_DISPATCH', :adminId, :details, clock_timestamp());`,
      {
        replacements: { queueId, adminId, details: JSON.stringify({ reason }) },
        type: QueryTypes.INSERT,
        transaction: t,
      }
    );

    return true;
  });
}

export async function forceResolveMessage(queueId: string, adminId: string, justification: string): Promise<boolean> {
  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    // Only permitted on SUBMITTED, UNKNOWN_TRANSIT, FAILED, FAILED_DELIVERY_TIMEOUT, FAILED_UNCONFIRMED_TRANSIT
    const [rows, rowCount]: any = await sequelize.query(
      `UPDATE "WhatsAppMessageQueue"
       SET "status" = 'ADMIN_RESOLVED',
           "lastAdminUserId" = :adminId,
           "lastAdminReason" = :justification,
           "lastAdminActionAt" = clock_timestamp(),
           "updatedAt" = clock_timestamp()
       WHERE "id" = :queueId
         AND "status" IN ('SUBMITTED', 'UNKNOWN_TRANSIT', 'FAILED', 'FAILED_DELIVERY_TIMEOUT', 'FAILED_UNCONFIRMED_TRANSIT')
       RETURNING "id";`,
      { replacements: { queueId, adminId, justification }, type: QueryTypes.UPDATE, transaction: t }
    );

    if (rowCount !== 1) {
      throw new Error('CANNOT_RESOLVE: Message is not in an administratively resolvable status');
    }

    await sequelize.query(
      `INSERT INTO "WhatsAppAdminAuditLog" ("id", "queueId", "action", "adminUserId", "details", "createdAt")
       VALUES (gen_random_uuid(), :queueId, 'FORCE_RESOLVE_MESSAGE', :adminId, :details, clock_timestamp());`,
      {
        replacements: { queueId, adminId, details: JSON.stringify({ justification }) },
        type: QueryTypes.INSERT,
        transaction: t,
      }
    );

    return true;
  });
}

export async function placeLegalHold(queueId: string, adminId: string, holdReason: string): Promise<string> {
  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    // ROOT LOCK: Lock operational queue row FIRST
    const [queueRow] = await sequelize.query<{ id: string; legalHold: boolean }>(
      `SELECT "id", "legalHold" FROM "WhatsAppMessageQueue" WHERE "id" = :queueId FOR UPDATE;`,
      { replacements: { queueId }, type: QueryTypes.SELECT, transaction: t }
    );
    if (!queueRow) throw new Error('OPERATIONAL_QUEUE_ROW_NOT_FOUND');

    // Update parent flag
    const [uRows, uCount]: any = await sequelize.query(
      `UPDATE "WhatsAppMessageQueue" SET "legalHold" = TRUE, "updatedAt" = clock_timestamp() WHERE "id" = :queueId;`,
      { replacements: { queueId }, type: QueryTypes.UPDATE, transaction: t }
    );
    if (uCount !== 1) throw new Error('FAILED_TO_SET_LEGAL_HOLD_FLAG');

    // Insert active hold
    const holdId = crypto.randomUUID();
    await sequelize.query(
      `INSERT INTO "WhatsAppLegalHolds" ("id", "operationalQueueId", "holdReason", "actorAdminId", "status", "createdAt", "updatedAt")
       VALUES (:holdId, :queueId, :holdReason, :adminId, 'ACTIVE', clock_timestamp(), clock_timestamp());`,
      { replacements: { holdId, queueId, holdReason, adminId }, type: QueryTypes.INSERT, transaction: t }
    );

    // Insert immutable audit event
    await sequelize.query(
      `INSERT INTO "WhatsAppLegalHoldEvents" ("id", "queueId", "eventType", "actorAdminId", "createdAt")
       VALUES (gen_random_uuid(), :queueId, 'HOLD_PLACED', :adminId, clock_timestamp());`,
      { replacements: { queueId, adminId }, type: QueryTypes.INSERT, transaction: t }
    );

    return holdId;
  });
}

export async function releaseLegalHold(holdId: string, adminId: string): Promise<boolean> {
  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    // Find target hold to identify parent queue
    const [targetHold] = await sequelize.query<{ operationalQueueId: string }>(
      `SELECT "operationalQueueId" FROM "WhatsAppLegalHolds" WHERE "id" = :holdId;`,
      { replacements: { holdId }, type: QueryTypes.SELECT, transaction: t }
    );
    if (!targetHold) throw new Error('LEGAL_HOLD_NOT_FOUND');

    // ROOT LOCK: Lock operational queue row FIRST
    const [queueRow] = await sequelize.query<{ id: string }>(
      `SELECT "id" FROM "WhatsAppMessageQueue" WHERE "id" = :queueId FOR UPDATE;`,
      { replacements: { queueId: targetHold.operationalQueueId }, type: QueryTypes.SELECT, transaction: t }
    );

    // Lock and update child hold row SECOND
    const [uRows, uCount]: any = await sequelize.query(
      `UPDATE "WhatsAppLegalHolds"
       SET "status" = 'RELEASED',
           "releasedAt" = clock_timestamp(),
           "releaseAdminId" = :adminId,
           "updatedAt" = clock_timestamp()
       WHERE "id" = :holdId AND "status" = 'ACTIVE';`,
      { replacements: { holdId, adminId }, type: QueryTypes.UPDATE, transaction: t }
    );
    if (uCount !== 1) throw new Error('HOLD_ALREADY_RELEASED_OR_MODIFIED');

    // Recalculate parent's legalHold flag from authoritative active hold records
    const [activeCount] = await sequelize.query<{ count: string }>(
      `SELECT COUNT(*)::text AS "count" 
       FROM "WhatsAppLegalHolds" 
       WHERE "operationalQueueId" = :queueId AND "status" = 'ACTIVE';`,
      { replacements: { queueId: targetHold.operationalQueueId }, type: QueryTypes.SELECT, transaction: t }
    );

    if (queueRow && parseInt(activeCount.count, 10) === 0) {
      await sequelize.query(
        `UPDATE "WhatsAppMessageQueue" SET "legalHold" = FALSE, "updatedAt" = clock_timestamp() WHERE "id" = :queueId;`,
        { replacements: { queueId: targetHold.operationalQueueId }, type: QueryTypes.UPDATE, transaction: t }
      );
    }

    // Insert immutable audit event
    await sequelize.query(
      `INSERT INTO "WhatsAppLegalHoldEvents" ("id", "queueId", "eventType", "actorAdminId", "createdAt")
       VALUES (gen_random_uuid(), :queueId, 'HOLD_RELEASED', :adminId, clock_timestamp());`,
      { replacements: { queueId: targetHold.operationalQueueId, adminId }, type: QueryTypes.INSERT, transaction: t }
    );

    return true;
  });
}
