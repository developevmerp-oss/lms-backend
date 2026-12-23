import crypto from 'crypto';
import { Op } from 'sequelize';
import OneToOneSession from '../models/oneToOneSession';
import OneToOneSlot from '../models/oneToOneSlot';
import PaymentTransaction from '../models/paymentTransaction';
import User from '../models/user';
import { resolveRazorpayKeys } from '../controllers/payment.controller';
import * as zoom from './zoom.service';
import { refundPercentFor } from './oneToOneSettings.service';
import { claimSlot, releaseSlot, releaseExpiredHolds } from './oneToOneSlots.service';
import { addHistory, notifyStudent, notifyAdmins, createZoomForSession, fmtIst, fmtRupees } from './oneToOneCore.service';
import { processDueRefund, handleRefundWebhook, retryFailedRefunds } from './oneToOneRefunds.service';
import { evaluateClasses } from './oneToOneAttendance.service';
import { sendReminders } from './oneToOneReminders.service';

/**
 * Paying for a 1:1 slot with Razorpay (the same account and keys as course purchases).
 *
 *   book  -> the slot is HELD for the student and a Razorpay order is created (the server set the price)
 *   pay   -> the student pays in Razorpay checkout
 *   confirm (two independent ways, whichever comes first):
 *             1. the browser sends the checkout proof to /verify-payment
 *             2. Razorpay's webhook says the payment was captured (works even if the student closed the page)
 *           -> exactly one of them turns the hold into a booking and creates the Zoom meeting
 *   no payment in time -> the hold expires and the slot goes back on sale
 */

export class PaymentError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 502, code = 'PAYMENT_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function paymentsReady(): Promise<boolean> {
  try {
    const k = await resolveRazorpayKeys();
    return Boolean(k.isConfigured && k.keyId && k.keySecret);
  } catch {
    return false;
  }
}

/** Creates the Razorpay order for a held slot. Never creates an unbacked order. */
export async function createRazorpayOrder(amountPaise: number, receipt: string, notes: Record<string, string>): Promise<{ orderId: string; keyId: string }> {
  const keys = await resolveRazorpayKeys();
  if (!keys.isConfigured || !keys.keySecret) throw new PaymentError('Online payment is not set up yet.', 503, 'PAYMENT_NOT_READY');
  let res: Response;
  try {
    res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}` },
      body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt: receipt.slice(0, 40), notes }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    console.error('[1:1 payment] Razorpay unreachable:', (err as Error).message);
    throw new PaymentError('Could not reach the payment gateway. Please try again in a moment.', 502, 'GATEWAY_UNREACHABLE');
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    console.error('[1:1 payment] Razorpay refused the order:', JSON.stringify(data).slice(0, 300));
    throw new PaymentError('The payment gateway did not accept the order. Please try again.', 502, 'GATEWAY_ERROR');
  }
  return { orderId: String(data.id), keyId: keys.keyId };
}

export async function checkoutKeyId(): Promise<string> {
  return (await resolveRazorpayKeys()).keyId;
}

export type CheckoutProof = { orderId: string; paymentId: string; signature: string };
export type VerifyResult =
  | { ok: true; method: string | null }
  | { ok: false; status: number; code: string; message: string; recoverable?: boolean };

/** Checks the proof the browser got from Razorpay: signature first, then Razorpay's own record of the payment. */
export async function verifyCheckout(proof: CheckoutProof, expectedPaise: number, expectedOrderId: string): Promise<VerifyResult> {
  const keys = await resolveRazorpayKeys();
  if (!keys.isConfigured || !keys.keySecret) return { ok: false, status: 503, code: 'PAYMENT_NOT_READY', message: 'Online payment is not set up yet.' };
  if (!proof.orderId || !proof.paymentId || !proof.signature) return { ok: false, status: 400, code: 'PROOF_MISSING', message: 'The payment details are incomplete.' };
  if (proof.orderId !== expectedOrderId) return { ok: false, status: 400, code: 'ORDER_MISMATCH', message: 'This payment does not belong to this booking.' };

  const expected = crypto.createHmac('sha256', keys.keySecret).update(`${proof.orderId}|${proof.paymentId}`).digest('hex');
  let valid = false;
  try {
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(proof.signature, 'hex');
    valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, status: 400, code: 'SIGNATURE_MISMATCH', message: 'The payment could not be verified. If money was taken, it will be refunded.' };

  let res: Response;
  try {
    res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(proof.paymentId)}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}` },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, status: 504, code: 'GATEWAY_TIMEOUT', message: 'The payment gateway is slow to answer. Your booking will be confirmed automatically once the payment is confirmed.', recoverable: true };
  }
  const p: any = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, status: 502, code: 'GATEWAY_ERROR', message: 'Could not check the payment with the gateway. Your booking will be confirmed automatically once the payment is confirmed.', recoverable: true };
  if (p.order_id !== proof.orderId) return { ok: false, status: 400, code: 'ORDER_MISMATCH', message: 'This payment does not belong to this booking.' };
  if (Number(p.amount) !== expectedPaise) return { ok: false, status: 400, code: 'AMOUNT_MISMATCH', message: 'The amount paid does not match the booking price.' };
  if (String(p.currency || 'INR').toUpperCase() !== 'INR') return { ok: false, status: 400, code: 'CURRENCY_MISMATCH', message: 'The payment currency does not match.' };
  if (p.status === 'failed') return { ok: false, status: 402, code: 'PAYMENT_FAILED', message: 'The payment failed at the bank. You were not charged. Please try again.' };
  if (p.status !== 'captured') {
    return { ok: false, status: 202, code: 'NOT_CAPTURED', message: 'Your payment is being processed. We will confirm your booking automatically as soon as the bank confirms it.', recoverable: true };
  }
  if (Number(p.amount_refunded) > 0) return { ok: false, status: 400, code: 'ALREADY_REFUNDED', message: 'This payment has already been refunded.' };
  return { ok: true, method: p.method || null };
}

export type ConfirmOutcome = 'confirmed' | 'already' | 'late_refund_due' | 'not_found';

/**
 * Turns a paid hold into a confirmed booking. Safe to call twice at the same moment (browser + webhook): only one
 * caller wins the pending -> paid switch and does the work, the other gets "already".
 */
export async function confirmPaidSession(
  sessionId: string,
  pay: { paymentId: string; signature?: string; method?: string | null }
): Promise<{ outcome: ConfirmOutcome; session?: any; zoomError?: string | null }> {
  const session: any = await OneToOneSession.findByPk(sessionId, { include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any);
  if (!session) return { outcome: 'not_found' };
  if (session.paymentStatus === 'paid') return { outcome: 'already', session };

  const [won] = (await OneToOneSession.update(
    { paymentStatus: 'paid', paymentId: pay.paymentId, paidAt: new Date() } as any,
    { where: { id: sessionId, paymentStatus: 'pending' } }
  )) as [number];
  if (!won) return { outcome: 'already', session: await OneToOneSession.findByPk(sessionId, { include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any) };

  await PaymentTransaction.update(
    { status: 'completed', paymentId: pay.paymentId, signature: pay.signature || null, paymentMethod: pay.method || 'Razorpay', paidAt: new Date(), failureReason: null } as any,
    { where: { orderId: session.paymentOrderId } }
  ).catch((e: Error) => console.error('[1:1 payment] could not update the transaction:', e.message));

  // The slot: normally still held for this student. If the hold already lapsed, try to take the slot again.
  let slotOk = false;
  if (session.status === 'awaiting_payment') {
    const [n] = (await OneToOneSlot.update(
      { status: 'booked', heldUntil: null, sessionId: session.id } as any,
      { where: { id: session.slotId, heldBy: session.studentId, status: 'held' } }
    )) as [number];
    slotOk = n === 1;
  }
  if (!slotOk) {
    slotOk = await claimSlot(session.slotId, session.studentId);
    if (slotOk) await OneToOneSlot.update({ sessionId: session.id } as any, { where: { id: session.slotId } });
  }

  if (!slotOk) {
    // Paid, but the time went to someone else: the student is owed the whole amount
    await session.update({
      status: 'expired',
      refundDuePaise: session.amountPaise,
      history: addHistory(session, 'system', 'paid_slot_lost', 'Paid after the hold ran out and the time was taken'),
    });
    await notifyStudent(session.studentId, '⚠️ Your 1:1 time was taken', `We received your payment of ${fmtRupees(session.amountPaise)} but the time you chose was booked by someone else. You are being refunded in full.`);
    await processDueRefund(session.id, { reason: 'paid after the time was taken' });
    return { outcome: 'late_refund_due', session };
  }

  await session.update({
    status: 'accepted',
    payUntil: null,
    history: addHistory(session, 'system', 'paid', `${fmtRupees(session.amountPaise)} paid`, session.scheduledAt),
  });

  // Confirmed automatically: create the Zoom meeting now (if Zoom is not ready the admin finishes it with "Create class")
  let zoomError: string | null = null;
  const z = await createZoomForSession(session);
  if (z.ok) {
    await session.update({
      status: 'scheduled',
      zoomJoinUrl: z.joinUrl,
      zoomStartUrl: z.startUrl || null,
      zoomMeetingId: z.meetingId || null,
      zoomPasscode: z.passcode || null,
      history: [...session.history, { at: new Date().toISOString(), by: 'system', action: 'class_created', time: new Date(session.scheduledAt).toISOString() }],
    });
  } else {
    zoomError = z.message;
  }

  await notifyStudent(
    session.studentId,
    '✅ Payment received, your 1:1 is booked',
    `"${session.topic}" is confirmed for ${fmtIst(session.scheduledAt)}. ${z.ok ? 'Open 1:1 Sessions and press Join at the time.' : 'The Join button will appear as soon as the meeting is ready.'}`
  );
  await notifyAdmins('🆕 New paid 1:1 booking', `${session.student?.name || 'A student'} paid ${fmtRupees(session.amountPaise)} for "${session.topic}" on ${fmtIst(session.scheduledAt)}.${zoomError ? ' The Zoom meeting still needs to be created.' : ''}`);
  return { outcome: 'confirmed', session, zoomError };
}

/** Holds that were not paid in time: the booking expires and the slot goes back on sale. */
export async function expireUnpaidSessions(now: Date = new Date()): Promise<number> {
  const rows: any[] = await OneToOneSession.findAll({ where: { status: 'awaiting_payment', payUntil: { [Op.lt]: now } } });
  for (const row of rows) {
    await row.update({ status: 'expired', history: addHistory(row, 'system', 'expired', 'Not paid in time') });
    await releaseSlot(row.slotId);
    if (row.paymentOrderId) {
      await PaymentTransaction.update({ status: 'cancelled', failureReason: 'Slot hold expired before payment' } as any, { where: { orderId: row.paymentOrderId, status: 'pending' } }).catch(() => {});
    }
    await notifyStudent(row.studentId, '⏰ Your 1:1 time was released', `You did not complete the payment for "${row.topic}" in time, so the slot is open to others again. You can book it again if it is still free.`);
  }
  await releaseExpiredHolds(now);
  return rows.length;
}

/**
 * A new time the admin suggested was not answered within 24 hours (or the original time arrived first):
 * it counts as declined, the slot is released, and a paid booking is refunded in full automatically.
 */
export async function expireUnansweredProposals(now: Date = new Date()): Promise<number> {
  const rows: any[] = await OneToOneSession.findAll({
    where: { status: 'rescheduled', proposalExpiresAt: { [Op.lt]: now } },
    include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }],
  } as any);
  for (const row of rows) {
    if (row.zoomMeetingId && zoom.isZoomConfigured()) {
      await zoom.deleteZoomMeeting(row.zoomMeetingId).catch((e: Error) => console.error('[zoom] delete 1:1 meeting failed:', e.message));
    }
    await row.update({
      status: 'declined',
      proposalExpiresAt: null,
      studentNote: 'No answer to the new time in time',
      zoomJoinUrl: null,
      zoomStartUrl: null,
      zoomMeetingId: null,
      zoomPasscode: null,
      history: addHistory(row, 'system', 'proposal_expired', 'The new time was not answered in time'),
    });
    await releaseSlot(row.slotId);
    const paid = row.paymentStatus === 'paid' && (row.amountPaise || 0) > 0;
    if (paid) await flagRefundDue(row, row.amountPaise || 0, 'the new time was not answered in time');
    await notifyStudent(
      row.studentId,
      '⏰ The suggested 1:1 time expired',
      `You did not answer the new time suggested for "${row.topic}" in time, so the booking was closed.${paid ? ` Your full refund of ${fmtRupees(row.amountPaise || 0)} is being sent to your original payment method.` : ' You can book again any time.'}`
    );
    await notifyAdmins('⏰ New time not answered', `${row.student?.name || 'A student'} did not answer the new time for "${row.topic}", so it was closed${paid ? ' and refunded in full' : ''}.`);
  }
  return rows.length;
}

let jobTimer: NodeJS.Timeout | null = null;
/** Runs the expiry, refund-retry and missed-class checks every minute. */
export function startOneToOneJobs(): void {
  if (jobTimer) return;
  jobTimer = setInterval(() => {
    expireUnpaidSessions().catch((e) => console.error('[1:1] expiry job failed:', e.message));
    expireUnansweredProposals().catch((e) => console.error('[1:1] proposal expiry job failed:', e.message));
    retryFailedRefunds().catch((e) => console.error('[1:1] refund retry job failed:', e.message));
    evaluateClasses().catch((e) => console.error('[1:1] missed-class job failed:', e.message));
    sendReminders().catch((e) => console.error('[1:1] reminder job failed:', e.message));
  }, 60e3);
  jobTimer.unref?.();
}

/* ---------------------------------------------------------------- refunds that are owed (sent in the next step) */

/** How much a student gets back for cancelling now, from the rules saved with the booking. */
export function cancelRefund(session: any, nowMs: number = Date.now()): { percent: number; paise: number } {
  if (!(session.amountPaise > 0) || session.paymentStatus !== 'paid') return { percent: 0, paise: 0 };
  const rules = Array.isArray(session.rulesSnapshot?.refundRules) ? session.rulesSnapshot.refundRules : [];
  const hours = (new Date(session.scheduledAt).getTime() - nowMs) / 3600e3;
  const percent = hours <= 0 ? 0 : refundPercentFor(rules, hours);
  return { percent, paise: Math.floor((session.amountPaise * percent) / 100) };
}

/** Records that money is owed and sends the refund through Razorpay straight away (automatic). */
export async function flagRefundDue(session: any, paise: number, reason: string): Promise<void> {
  if (!(paise > 0)) return;
  await session.update({ refundDuePaise: paise });
  await processDueRefund(session.id, { reason });
}

/* ---------------------------------------------------------------- Razorpay webhook */

export async function handleRazorpayWebhook(rawBody: Buffer | string | undefined, signature: string | undefined): Promise<{ status: number; body: any }> {
  const secret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    console.warn('[1:1 payment] RAZORPAY_WEBHOOK_SECRET is not set: webhook ignored');
    return { status: 503, body: { success: false, message: 'Webhook is not configured.' } };
  }
  if (!rawBody || !signature) return { status: 400, body: { success: false, message: 'Missing signature.' } };

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  let valid = false;
  try {
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(signature, 'hex');
    valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    valid = false;
  }
  if (!valid) return { status: 400, body: { success: false, message: 'Invalid signature.' } };

  let event: any;
  try {
    event = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
  } catch {
    return { status: 400, body: { success: false, message: 'Invalid body.' } };
  }

  const name = String(event?.event || '');
  if (name === 'refund.processed' || name === 'refund.failed' || name === 'refund.created') {
    const r = await handleRefundWebhook(name, event?.payload?.refund?.entity);
    return { status: 200, body: { success: true, outcome: r.outcome } };
  }
  if (name !== 'payment.captured' && name !== 'order.paid') return { status: 200, body: { success: true, ignored: name } };

  const payment = event?.payload?.payment?.entity;
  const orderId = String(payment?.order_id || event?.payload?.order?.entity?.id || '');
  if (!payment?.id || !orderId) return { status: 200, body: { success: true, ignored: 'no payment' } };

  const tx: any = await PaymentTransaction.findOne({ where: { orderId, itemType: 'ONE_TO_ONE' } });
  if (!tx) return { status: 200, body: { success: true, ignored: 'not a 1:1 payment' } }; // course payments are confirmed by their own flow

  if (Number(payment.amount) !== Math.round(Number(tx.amount) * 100)) {
    console.error(`[1:1 payment] webhook amount mismatch for ${orderId}`);
    return { status: 200, body: { success: true, ignored: 'amount mismatch' } };
  }
  const result = await confirmPaidSession(String(tx.referenceId), { paymentId: String(payment.id), method: payment.method || null });
  return { status: 200, body: { success: true, outcome: result.outcome } };
}
