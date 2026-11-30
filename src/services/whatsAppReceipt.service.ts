import { sequelize } from '../config/database';
import { QueryTypes, Transaction } from 'sequelize';

export interface IntakeResult {
  receiptId: string;
  isDuplicate: boolean;
  currentStatus: string;
}

export interface ReceiptClaim {
  id: string;
  payload: any;
  workerId: string;
  claimToken: string;
  attemptNumber: number;
  leaseExpiresAt: Date;
}

/**
 * Atomic Webhook Intake:
 * Inserts new webhook payload or returns existing receipt if already received,
 * avoiding system column (xmax) pitfalls.
 */
export async function intakeWebhookPayload(semanticEventId: string, payload: any): Promise<IntakeResult> {
  const [rows, rowCount]: any = await sequelize.query(
    `INSERT INTO "WhatsAppWebhookReceipts" (
       "id", "semanticEventId", "payload", "status", "retryCount", "receivedAt", "createdAt", "updatedAt"
     ) VALUES (
       gen_random_uuid(), :semanticEventId, :payload, 'PENDING', 0, clock_timestamp(), clock_timestamp(), clock_timestamp()
     )
     ON CONFLICT ("semanticEventId") DO NOTHING
     RETURNING "id", "status";`,
    {
      replacements: { semanticEventId, payload: JSON.stringify(payload) },
      type: QueryTypes.INSERT,
    }
  );

  // Fresh insertion
  if (rowCount === 1 && rows && rows.length > 0) {
    return {
      receiptId: rows[0].id,
      isDuplicate: false,
      currentStatus: 'PENDING',
    };
  }

  // Duplicate detected; cleanly query existing record
  const existingRows = await sequelize.query<{ id: string; status: string }>(
    `SELECT "id", "status" 
     FROM "WhatsAppWebhookReceipts" 
     WHERE "semanticEventId" = :semanticEventId;`,
    {
      replacements: { semanticEventId },
      type: QueryTypes.SELECT,
    }
  );

  if (!existingRows || existingRows.length === 0) {
    throw new Error('CONCURRENT_RECEIPT_RACE: Conflict occurred but existing record not found');
  }

  return {
    receiptId: existingRows[0].id,
    isDuplicate: true,
    currentStatus: existingRows[0].status,
  };
}

/**
 * Worker Claim Acquisition:
 * Acquires unhandled or stale processing receipts with SKIP LOCKED,
 * generating a monotonic BIGINT claimToken per receipt.
 */
export async function claimWebhookReceipts(workerId: string, limit = 10): Promise<ReceiptClaim[]> {
  return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async (t) => {
    const receipts = await sequelize.query<{ id: string; payload: any; retryCount: number }>(
      `SELECT "id", "payload", "retryCount"
       FROM "WhatsAppWebhookReceipts"
       WHERE (
         ("status" = 'PENDING' AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= clock_timestamp()))
         OR
         ("status" = 'PROCESSING' AND "claimedAt" < clock_timestamp() - INTERVAL '60 seconds' AND "retryCount" < 5)
       )
       ORDER BY "receivedAt" ASC
       LIMIT :limit
       FOR UPDATE SKIP LOCKED;`,
      { replacements: { limit }, type: QueryTypes.SELECT, transaction: t }
    );

    if (receipts.length === 0) return [];

    const claims: ReceiptClaim[] = [];
    const leaseExpiresAt = new Date(Date.now() + 60000);

    for (const receipt of receipts) {
      // Allocate unique per-receipt monotonic token from sequence
      const [seq] = await sequelize.query<{ nextval: string }>(
        `SELECT nextval('whatsapp_receipt_claim_seq') AS nextval;`,
        { type: QueryTypes.SELECT, transaction: t }
      );
      const claimToken = seq.nextval;
      const attemptNumber = receipt.retryCount + 1;

      const [rows, rowCount]: any = await sequelize.query(
        `UPDATE "WhatsAppWebhookReceipts"
         SET "status" = 'PROCESSING',
             "workerId" = :workerId,
             "claimToken" = :claimToken::BIGINT,
             "claimedAt" = clock_timestamp(),
             "retryCount" = :attemptNumber,
             "updatedAt" = clock_timestamp()
         WHERE "id" = :id
           AND ("status" = 'PENDING' OR ("status" = 'PROCESSING' AND "claimedAt" < clock_timestamp() - INTERVAL '60 seconds'));`,
        {
          replacements: { id: receipt.id, workerId, claimToken, attemptNumber },
          type: QueryTypes.UPDATE,
          transaction: t,
        }
      );

      if (rowCount === 1) {
        claims.push({
          id: receipt.id,
          payload: receipt.payload,
          workerId,
          claimToken,
          attemptNumber,
          leaseExpiresAt,
        });
      }
    }

    return claims;
  });
}

/**
 * Successful Finalization:
 * Transitions receipt to PROCESSED, fencing against stale workers with claimToken and status.
 */
export async function finalizeReceiptSuccess(receiptId: string, workerId: string, claimToken: string): Promise<void> {
  const [rows, rowCount]: any = await sequelize.query(
    `UPDATE "WhatsAppWebhookReceipts"
     SET "status" = 'PROCESSED',
         "processedAt" = clock_timestamp(),
         "updatedAt" = clock_timestamp()
     WHERE "id" = :receiptId
       AND "workerId" = :workerId
       AND "claimToken" = :claimToken::BIGINT
       AND "status" = 'PROCESSING';`,
    {
      replacements: { receiptId, workerId, claimToken },
      type: QueryTypes.UPDATE,
    }
  );

  if (rowCount !== 1) {
    throw new Error(`STALE_OR_INVALID_CLAIM: Receipt ${receiptId} could not be finalized by worker ${workerId}`);
  }
}

/**
 * Failed Processing Finalization with Type-Safe Interval Backoff:
 * If attempts >= 5, moves to QUARANTINED. Otherwise schedules retry.
 */
export async function finalizeReceiptFailure(
  receiptId: string,
  workerId: string,
  claimToken: string,
  attemptNumber: number,
  errorMessage: string
): Promise<void> {
  const isExhausted = attemptNumber >= 5;
  const backoffSecs = Math.min(Math.pow(2, attemptNumber) * 5, 300);

  if (isExhausted) {
    const [rows, rowCount]: any = await sequelize.query(
      `UPDATE "WhatsAppWebhookReceipts"
       SET "status" = 'QUARANTINED',
           "lastError" = :errorMessage,
           "quarantinedAt" = clock_timestamp(),
           "updatedAt" = clock_timestamp()
       WHERE "id" = :receiptId
         AND "workerId" = :workerId
         AND "claimToken" = :claimToken::BIGINT
         AND "status" = 'PROCESSING';`,
      { replacements: { receiptId, workerId, claimToken, errorMessage }, type: QueryTypes.UPDATE }
    );
    if (rowCount !== 1) throw new Error('STALE_CLAIM_ON_QUARANTINE');
  } else {
    const [rows, rowCount]: any = await sequelize.query(
      `UPDATE "WhatsAppWebhookReceipts"
       SET "status" = 'PENDING',
           "lastError" = :errorMessage,
           "nextAttemptAt" = clock_timestamp() + (:backoffSecs * INTERVAL '1 second'),
           "workerId" = NULL,
           "updatedAt" = clock_timestamp()
       WHERE "id" = :receiptId
         AND "workerId" = :workerId
         AND "claimToken" = :claimToken::BIGINT
         AND "status" = 'PROCESSING';`,
      { replacements: { receiptId, workerId, claimToken, errorMessage, backoffSecs }, type: QueryTypes.UPDATE }
    );
    if (rowCount !== 1) throw new Error('STALE_CLAIM_ON_RETRY');
  }
}

/**
 * Sweeper for Abandoned Fifth Attempts:
 * Ensures crashed workers on their 5th attempt do not leave records permanently stuck.
 */
export async function sweepExhaustedReceipts(): Promise<number> {
  const result: any = await sequelize.query(
    `UPDATE "WhatsAppWebhookReceipts"
     SET "status" = 'QUARANTINED',
         "lastError" = 'MAX_RETRIES_EXCEEDED_ABANDONED_LEASE',
         "quarantinedAt" = clock_timestamp(),
         "updatedAt" = clock_timestamp()
     WHERE "status" = 'PROCESSING'
       AND "claimedAt" < clock_timestamp() - INTERVAL '60 seconds'
       AND "retryCount" >= 5;`,
    { type: QueryTypes.BULKUPDATE }
  );
  return typeof result === 'number' ? result : (Array.isArray(result) ? result[1] : 0);
}
