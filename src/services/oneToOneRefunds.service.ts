import { Op } from 'sequelize';
import OneToOneSession from '../models/oneToOneSession';
import OneToOneRefund from '../models/oneToOneRefund';
import PaymentTransaction from '../models/paymentTransaction';
import User from '../models/user';
import { resolveRazorpayKeys } from '../controllers/payment.controller';
import { addHistory, notifyAdmins, notifyStudent, fmtRupees } from './oneToOneCore.service';
import { syncCreditNotes } from './oneToOneInvoices.service';

/**
 * Automatic refunds for paid 1:1 sessions, through the same Razorpay account that took the payment.
 *
 *   refundDuePaise on the session = money the student is owed and that has not been sent yet.
 *   processDueRefund() sends it to Razorpay, once (a conditional update decides who sends it).
 *   Razorpay then reports the result with the refund.processed / refund.failed webhooks.
 *   A refund that fails is owed again, the admin is alerted, and temporary failures are retried by the minute job.
 */

const MAX_ATTEMPTS = 4;
const RETRY_AFTER_MINUTES = [5, 15, 60];

export type RefundResult =
  | { ok: true; status: 'pending' | 'processed'; paise: number }
  | { ok: false; skipped?: boolean; retryable: boolean; message: string; paise: number };

type GatewayAnswer = { ok: true; id: string; status: string } | { ok: false; retryable: boolean; message: string };

async function callRazorpayRefund(paymentId: string, paise: number, rowId: string, reason: string, sessionId: string): Promise<GatewayAnswer> {
  const keys = await resolveRazorpayKeys();
  if (!keys.isConfigured || !keys.keySecret) return { ok: false, retryable: false, message: 'Razorpay is not configured on the server.' };
  let res: Response;
  try {
    res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}` },
      body: JSON.stringify({ amount: paise, speed: 'normal', receipt: `rf_${rowId.slice(0, 30)}`, notes: { kind: 'ONE_TO_ONE', sessionId, reason: reason.slice(0, 200) } }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return { ok: false, retryable: true, message: `Could not reach Razorpay: ${(err as Error).message}` };
  }
  const data: any = await res.json().catch(() => ({}));
  if (res.ok && data?.id) return { ok: true, id: String(data.id), status: String(data.status || 'pending') };
  const message = String(data?.error?.description || `Razorpay refused the refund (HTTP ${res.status})`);
  return { ok: false, retryable: res.status >= 500 || res.status === 429, message };
}

/** Sends whatever is owed on a session to Razorpay. Safe to call many times: only one call sends the money. */
export async function processDueRefund(sessionId: string, opts: { reason?: string; initiatedBy?: 'system' | 'admin' | 'student' } = {}): Promise<RefundResult> {
  const session: any = await OneToOneSession.findByPk(sessionId, { include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any);
  const skip = (message: string): RefundResult => ({ ok: false, skipped: true, retryable: false, message, paise: 0 });
  if (!session) return skip('Session not found.');
  const due = session.refundDuePaise || 0;
  if (!(due > 0)) return skip('Nothing is owed.');

  const reason = opts.reason || 'Refund for a 1:1 session';
  const who = session.student?.name || 'the student';
  if (!session.paymentId) {
    await notifyAdmins('⚠️ Refund needs attention', `${fmtRupees(due)} is owed to ${who} for "${session.topic}" but the payment id is missing, so it cannot be sent automatically. Please refund it from the Razorpay dashboard.`);
    return { ok: false, retryable: false, message: 'The payment id is missing.', paise: due };
  }

  // never refund more than was paid
  const remaining = Math.max(0, (session.amountPaise || 0) - (session.refundRequestedPaise || 0));
  const paise = Math.min(due, remaining);
  if (paise <= 0) {
    await session.update({ refundDuePaise: 0 });
    return skip('Everything paid has already been refunded.');
  }

  // Only one caller wins this switch, so the money is never sent twice
  const [won] = (await OneToOneSession.update({ refundDuePaise: 0, refundStatus: 'pending' } as any, { where: { id: sessionId, refundDuePaise: due } })) as [number];
  if (won !== 1) return skip('This refund is already being sent.');

  const attempts = (await OneToOneRefund.count({ where: { sessionId, status: 'failed' } })) + 1;
  const row: any = await OneToOneRefund.create({
    sessionId,
    paymentId: session.paymentId,
    amountPaise: paise,
    reason: reason.slice(0, 300),
    initiatedBy: opts.initiatedBy || 'system',
    status: 'creating',
    attempts,
  } as any);

  const r = await callRazorpayRefund(session.paymentId, paise, row.id, reason, sessionId);
  if (r.ok) {
    const processed = r.status === 'processed';
    await row.update({ razorpayRefundId: r.id, status: processed ? 'processed' : 'pending', processedAt: processed ? new Date() : null });
    await OneToOneSession.update({ refundRequestedPaise: (session.refundRequestedPaise || 0) + paise, refundStatus: processed ? 'processed' : 'pending' } as any, { where: { id: sessionId } });
    await session.update({ history: addHistory(session, 'system', 'refund_started', `${fmtRupees(paise)} - ${reason}`) });
    await notifyStudent(session.studentId, '💸 Your refund has started', `${fmtRupees(paise)} for "${session.topic}" is on its way back to your original payment method. It can take about 5 to 7 working days to show.`);
    await notifyAdmins('💸 Refund sent', `${fmtRupees(paise)} to ${who} for "${session.topic}" (${reason}). Razorpay refund ${r.id}.`);
    if (processed) await finalizeRefunds(sessionId, paise);
    return { ok: true, status: processed ? 'processed' : 'pending', paise };
  }

  // Razorpay said no, or could not be reached: it is owed again
  const retryable = r.retryable && attempts < MAX_ATTEMPTS;
  await row.update({
    status: 'failed',
    failureReason: r.message.slice(0, 500),
    retryAt: retryable ? new Date(Date.now() + RETRY_AFTER_MINUTES[Math.min(attempts - 1, RETRY_AFTER_MINUTES.length - 1)] * 60e3) : null,
  });
  await OneToOneSession.update({ refundDuePaise: due, refundStatus: 'failed' } as any, { where: { id: sessionId } });
  await notifyAdmins(
    retryable ? '⏳ Refund delayed' : '⚠️ Refund failed',
    `${fmtRupees(due)} for ${who} ("${session.topic}") could not be sent: ${r.message}. ${retryable ? 'We will try again automatically.' : 'Please retry it from the 1:1 bookings page, or refund it from the Razorpay dashboard.'}`
  );
  return { ok: false, retryable, message: r.message, paise: due };
}

/** Works out the totals after a refund was confirmed, and updates the session and the payment record. */
export async function finalizeRefunds(sessionId: string, justProcessedPaise = 0): Promise<void> {
  const session: any = await OneToOneSession.findByPk(sessionId);
  if (!session) return;
  const rows: any[] = await OneToOneRefund.findAll({ where: { sessionId } });
  const processed = rows.filter((r) => r.status === 'processed').reduce((sum, r) => sum + (r.amountPaise || 0), 0);
  const inFlight = rows.some((r) => r.status === 'pending' || r.status === 'creating');
  const failedOwed = (session.refundDuePaise || 0) > 0;
  await session.update({
    paymentStatus: processed >= (session.amountPaise || 0) && processed > 0 ? 'refunded' : processed > 0 ? 'partially_refunded' : session.paymentStatus,
    refundStatus: inFlight ? 'pending' : failedOwed ? 'failed' : processed > 0 ? 'processed' : session.refundStatus,
  });
  if (session.paymentOrderId) {
    await PaymentTransaction.update({ refundedPaise: processed } as any, { where: { orderId: session.paymentOrderId } }).catch(() => {});
  }
  await syncCreditNotes(sessionId, processed); // an issued invoice gets a credit note for the admin to approve
  if (justProcessedPaise > 0) {
    await notifyStudent(session.studentId, '✅ Refund processed', `${fmtRupees(justProcessedPaise)} for "${session.topic}" has been refunded to your original payment method.`);
  }
}

/** Refund events from Razorpay: refund.processed / refund.failed (and refunds made by hand in the dashboard). */
export async function handleRefundWebhook(eventName: string, entity: any): Promise<{ outcome: string }> {
  const rid = String(entity?.id || '');
  if (!rid) return { outcome: 'ignored' };
  let row: any = await OneToOneRefund.findOne({ where: { razorpayRefundId: rid } });

  if (!row) {
    // Someone refunded this payment in the Razorpay dashboard: keep our records in step
    const tx: any = await PaymentTransaction.findOne({ where: { paymentId: String(entity?.payment_id || ''), itemType: 'ONE_TO_ONE' } });
    if (!tx || eventName === 'refund.failed') return { outcome: 'ignored' };
    const sess: any = await OneToOneSession.findByPk(String(tx.referenceId));
    if (!sess) return { outcome: 'ignored' };
    const amount = Number(entity.amount) || 0;
    row = await OneToOneRefund.create({
      sessionId: sess.id,
      paymentId: sess.paymentId,
      razorpayRefundId: rid,
      amountPaise: amount,
      reason: 'Refund made in the Razorpay dashboard',
      initiatedBy: 'dashboard',
      status: 'pending',
    } as any);
    await OneToOneSession.update(
      { refundRequestedPaise: (sess.refundRequestedPaise || 0) + amount, refundDuePaise: Math.max(0, (sess.refundDuePaise || 0) - amount), refundStatus: 'pending' } as any,
      { where: { id: sess.id } }
    );
  }

  if (eventName === 'refund.processed') {
    if (row.status === 'processed') return { outcome: 'already' };
    await row.update({ status: 'processed', processedAt: new Date() });
    await finalizeRefunds(row.sessionId, row.amountPaise);
    return { outcome: 'processed' };
  }

  if (eventName === 'refund.failed') {
    if (row.status === 'failed') return { outcome: 'already' };
    await row.update({ status: 'failed', failureReason: 'Razorpay could not complete the refund', retryAt: null });
    const sess: any = await OneToOneSession.findByPk(row.sessionId, { include: [{ model: User, as: 'student', attributes: ['id', 'name'] }] } as any);
    if (sess) {
      await sess.update({
        refundDuePaise: (sess.refundDuePaise || 0) + row.amountPaise,
        refundRequestedPaise: Math.max(0, (sess.refundRequestedPaise || 0) - row.amountPaise),
        refundStatus: 'failed',
      });
      await notifyAdmins('⚠️ Refund failed at the bank', `${fmtRupees(row.amountPaise)} for ${sess.student?.name || 'a student'} ("${sess.topic}") could not be completed by Razorpay. Please retry it from the 1:1 bookings page or refund it from the Razorpay dashboard.`);
    }
    return { outcome: 'failed' };
  }
  return { outcome: 'ignored' };
}

/** A refund that was sent outside the software (the admin did it by hand): keep the trail and the totals right. */
export async function recordManualRefund(sessionId: string): Promise<number> {
  const session: any = await OneToOneSession.findByPk(sessionId);
  const due = session?.refundDuePaise || 0;
  if (!session || due <= 0) return 0;
  await OneToOneRefund.create({
    sessionId,
    paymentId: session.paymentId,
    amountPaise: due,
    reason: 'Refunded by hand by the admin',
    initiatedBy: 'admin',
    status: 'processed',
    processedAt: new Date(),
  } as any);
  await session.update({ refundDuePaise: 0, refundRequestedPaise: (session.refundRequestedPaise || 0) + due });
  await finalizeRefunds(sessionId, 0);
  return due;
}

/** Refund attempts that failed for a temporary reason are tried again when their time comes. */
export async function retryFailedRefunds(now: Date = new Date()): Promise<number> {
  const rows: any[] = await OneToOneRefund.findAll({ where: { status: 'failed', retryAt: { [Op.lt]: now } } });
  let n = 0;
  for (const row of rows) {
    await row.update({ retryAt: null }); // taken: nobody else retries this one
    const r = await processDueRefund(row.sessionId, { reason: row.reason, initiatedBy: 'system' });
    if (r.ok) n++;
  }
  return n;
}
