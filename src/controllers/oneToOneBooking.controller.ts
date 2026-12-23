import { Response } from 'express';
import { Op } from 'sequelize';
import OneToOneSession from '../models/oneToOneSession';
import OneToOneSlot from '../models/oneToOneSlot';
import PaymentTransaction from '../models/paymentTransaction';
import User from '../models/user';
import { AuthRequest } from '../middleware/auth.middleware';
import { getSettings, quotePrice, levelCodeOf, rulesSnapshot } from '../services/oneToOneSettings.service';
import { releaseExpiredHolds, claimSlot, releaseSlot } from '../services/oneToOneSlots.service';
import { present, addHistory, createZoomForSession, notifyAdmins, notifyStudent } from './oneToOne.controller';
import { rescheduleInfo } from '../services/oneToOneCore.service';
import * as zoom from '../services/zoom.service';
import {
  paymentsReady,
  createRazorpayOrder,
  checkoutKeyId,
  verifyCheckout,
  confirmPaidSession,
  PaymentError,
} from '../services/oneToOnePayments.service';

/**
 * Student side of slot booking: see the settings and terms, see free slots with their price, book one.
 * A free slot (or a 100% discount) confirms at once and creates the Zoom meeting. Paid slots are added in the payment step.
 */

const text = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const fail = (res: Response, status: number, message: string, code?: string) =>
  res.status(status).json({ success: false, message, code });
const fmtIst = (d: Date | string) =>
  new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' IST';

// What the booking page needs: prices, the student's discount, the terms and the rules in short
export const getBookingInfo = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const settings = await getSettings();
    const student: any = await User.findByPk(req.user!.id, { attributes: ['membershipLevel', 'rank'] });
    const level = levelCodeOf(student);
    const upcoming = await OneToOneSession.count({
      where: { studentId: req.user!.id, status: { [Op.in]: ['accepted', 'scheduled'] }, scheduledAt: { [Op.gt]: new Date() } },
    });
    return res.status(200).json({
      success: true,
      data: {
        enabled: settings.enabled,
        prices: settings.prices,
        priceIncludesGst: settings.priceIncludesGst,
        level,
        discountPercent: settings.levelDiscounts[level] || 0,
        holdMinutes: settings.slots.holdMinutes,
        minNoticeHours: settings.slots.minNoticeHours,
        upcomingCount: upcoming,
        maxUpcoming: settings.slots.maxUpcomingPerStudent,
        paymentsReady: await paymentsReady(),
        terms: { version: settings.terms.version, body: settings.terms.body },
        policy: {
          refundRules: settings.refundRules,
          studentMissedPercent: settings.studentMissedPercent,
          adminMissedPercent: settings.adminMissedPercent,
          lateMinutes: settings.lateMinutes,
          studentReschedule: settings.studentReschedule,
          reportWindowHours: settings.reportWindowHours,
        },
      },
    });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Open slots for the next days, each with the price this student would pay
export const listSlots = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    await releaseExpiredHolds();
    const settings = await getSettings();
    const student: any = await User.findByPk(req.user!.id, { attributes: ['membershipLevel', 'rank'] });
    const level = levelCodeOf(student);
    const now = Date.now();
    const from = new Date(now + settings.slots.minNoticeHours * 3600e3);
    const to = new Date(now + (settings.slots.bookingWindowDays + 1) * 86400e3);

    const rows: any[] = settings.enabled
      ? await OneToOneSlot.findAll({
          where: { status: 'open', startsAt: { [Op.gte]: from, [Op.lte]: to } },
          order: [['startsAt', 'ASC']],
          limit: 600,
        })
      : [];

    const slots = rows.map((s) => {
      const q = quotePrice(settings, s.minutes, level, s.isFree);
      return {
        id: s.id,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        minutes: s.minutes,
        isFree: q.isFree,
        listPaise: q.listPaise,
        discountPercent: q.discountPercent,
        finalPaise: q.finalPaise,
        priced: q.reason !== 'no_price',
      };
    });
    return res.status(200).json({ success: true, data: slots.filter((s) => s.priced) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Book a slot
export const bookSlot = async (req: AuthRequest, res: Response): Promise<any> => {
  let claimedSlotId: string | null = null;
  try {
    const studentId = req.user!.id;
    const settings = await getSettings();
    if (!settings.enabled) return fail(res, 403, '1:1 bookings are switched off right now.');

    const topic = text(req.body.topic, 200);
    const details = text(req.body.details, 2000);
    if (!topic) return fail(res, 400, 'Please tell us what you want to discuss.');
    if (req.body.acceptTerms !== true || Number(req.body.termsVersion) !== settings.terms.version) {
      return fail(res, 400, 'Please read and accept the latest Terms and Conditions to continue.', 'TERMS_REQUIRED');
    }

    const upcoming = await OneToOneSession.count({
      where: { studentId, status: { [Op.in]: ['accepted', 'scheduled'] }, scheduledAt: { [Op.gt]: new Date() } },
    });
    if (upcoming >= settings.slots.maxUpcomingPerStudent) {
      return fail(res, 409, `You already have ${upcoming} upcoming 1:1 sessions. Please attend or cancel one before booking another.`);
    }

    const slot: any = await OneToOneSlot.findByPk(String(req.body.slotId || ''));
    if (!slot || slot.status !== 'open') return fail(res, 409, 'That time was just taken. Please pick another slot.', 'SLOT_TAKEN');
    if (new Date(slot.startsAt).getTime() < Date.now() + settings.slots.minNoticeHours * 3600e3) {
      return fail(res, 409, 'That time is too soon to book. Please pick a later slot.');
    }

    const student: any = await User.findByPk(studentId, { attributes: ['id', 'name', 'email', 'membershipLevel', 'rank'] });
    const quote = quotePrice(settings, slot.minutes, levelCodeOf(student), slot.isFree);
    if (quote.reason === 'no_price') return fail(res, 409, 'This session length has no price set yet. Please contact support.');
    const payable = !quote.isFree;
    if (payable && !(await paymentsReady())) {
      return fail(res, 409, 'Online payment is not available right now. Please choose a free slot or try again later.', 'PAYMENT_NOT_READY');
    }

    // One conditional update decides who gets the slot. A paid slot is only HELD while the student pays.
    const holdUntil = payable ? new Date(Date.now() + settings.slots.holdMinutes * 60e3) : undefined;
    if (!(await claimSlot(slot.id, studentId, { holdUntil }))) return fail(res, 409, 'That time was just taken. Please pick another slot.', 'SLOT_TAKEN');
    claimedSlotId = slot.id;

    // The server decides the price; Razorpay only ever sees the amount calculated here
    let order: { orderId: string; keyId: string } | null = null;
    if (payable) {
      try {
        order = await createRazorpayOrder(quote.finalPaise, `o2o_${String(slot.id).slice(0, 8)}_${Date.now().toString(36)}`, {
          slotId: String(slot.id),
          studentId,
          kind: 'ONE_TO_ONE',
          topic: topic.slice(0, 60),
        });
      } catch (err) {
        await releaseSlot(slot.id).catch(() => {});
        claimedSlotId = null;
        if (err instanceof PaymentError) return fail(res, err.status, err.message, err.code);
        throw err;
      }
    }

    const session: any = await OneToOneSession.create({
      studentId,
      topic,
      details,
      durationMinutes: slot.minutes,
      requestedAt: slot.startsAt,
      scheduledAt: slot.startsAt,
      status: payable ? 'awaiting_payment' : 'accepted',
      source: 'slot',
      slotId: slot.id,
      isFree: quote.isFree,
      listPricePaise: quote.listPaise,
      discountPercent: quote.discountPercent,
      amountPaise: quote.finalPaise,
      paymentStatus: payable ? 'pending' : 'none',
      payUntil: holdUntil || null,
      paymentOrderId: order?.orderId || null,
      termsVersion: settings.terms.version,
      termsAcceptedAt: new Date(),
      termsAcceptedIp: String(req.ip || '').slice(0, 64),
      rulesSnapshot: rulesSnapshot(settings),
      history: [],
    } as any);
    session.student = student;
    claimedSlotId = null; // from here the booking owns the slot

    await OneToOneSlot.update({ sessionId: session.id } as any, { where: { id: slot.id } });

    if (payable && order) {
      try {
        await PaymentTransaction.create({
          orderId: order.orderId,
          tierCode: 'ONE_TO_ONE',
          tierName: `Mentor 1:1 · ${slot.minutes} min`,
          amount: quote.finalPaise / 100,
          currency: 'INR',
          customerName: student?.name || 'Student',
          customerEmail: String(student?.email || '').toLowerCase(),
          customerPhone: '',
          userId: studentId,
          status: 'pending',
          itemType: 'ONE_TO_ONE',
          referenceId: session.id,
        } as any);
      } catch (e) {
        // no payment record means a payment could not be matched later: undo the hold
        await session.update({ status: 'cancelled', history: addHistory(session, 'system', 'cancelled', 'Could not record the payment') });
        await releaseSlot(slot.id).catch(() => {});
        throw e;
      }
      await session.update({ history: addHistory(session, 'student', 'booked', 'Time held. Waiting for payment.', slot.startsAt) });
      return res.status(201).json({
        success: true,
        message: `Time held for ${settings.slots.holdMinutes} minutes. Please complete the payment.`,
        data: present(session, false),
        payment: {
          orderId: order.orderId,
          amountPaise: quote.finalPaise,
          currency: 'INR',
          keyId: order.keyId,
          payUntil: holdUntil,
          description: `1:1 session · ${slot.minutes} min`,
        },
      });
    }

    // Confirmed automatically: create the Zoom meeting now. If Zoom is not ready the booking still stands and
    // the admin sees it under "Create class" to finish it.
    let zoomError: string | null = null;
    const z = await createZoomForSession(session);
    let history = addHistory(session, 'student', 'booked', quote.isFree ? 'Free slot, confirmed automatically' : undefined, slot.startsAt);
    if (z.ok) {
      await session.update({
        status: 'scheduled',
        zoomJoinUrl: z.joinUrl,
        zoomStartUrl: z.startUrl || null,
        zoomMeetingId: z.meetingId || null,
        zoomPasscode: z.passcode || null,
        history: [...history, { at: new Date().toISOString(), by: 'system', action: 'class_created', time: new Date(slot.startsAt).toISOString() }],
      });
    } else {
      zoomError = z.message;
      await session.update({ history });
    }

    await notifyAdmins('🆕 New 1:1 booking', `${student?.name || 'A student'} booked "${topic}" for ${fmtIst(slot.startsAt)}${quote.isFree ? ' (free slot)' : ''}.${zoomError ? ' The Zoom meeting still needs to be created.' : ''}`);
    await notifyStudent(
      studentId,
      '✅ Your 1:1 class is booked',
      `"${topic}" is confirmed for ${fmtIst(slot.startsAt)}. ${z.ok ? 'Open 1:1 Sessions and press Join at the time.' : 'The Join button will appear as soon as the meeting is ready.'}`
    );

    return res.status(201).json({
      success: true,
      message: z.ok ? 'Booked! Your Join button is ready in 1:1 Sessions.' : 'Booked! Your Join button will appear as soon as the meeting is ready.',
      zoomError,
      data: present(session, false),
    });
  } catch (error: any) {
    console.error('[1:1] booking failed:', error);
    if (claimedSlotId) await releaseSlot(claimedSlotId).catch(() => {});
    return fail(res, 500, 'Could not complete the booking. Please try again.');
  }
};

// Student: pay for a held booking again (the checkout window was closed before paying)
export const getPaymentOrder = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s: any = await OneToOneSession.findOne({ where: { id: String(req.params.id), studentId: req.user!.id } });
    if (!s) return fail(res, 404, 'Booking not found.');
    if (s.status !== 'awaiting_payment' || !s.paymentOrderId) return fail(res, 409, 'There is nothing to pay for this booking.');
    if (!s.payUntil || new Date(s.payUntil).getTime() <= Date.now()) return fail(res, 409, 'The time you chose is no longer held. Please book again.', 'HOLD_EXPIRED');
    return res.status(200).json({
      success: true,
      data: {
        orderId: s.paymentOrderId,
        amountPaise: s.amountPaise,
        currency: 'INR',
        keyId: await checkoutKeyId(),
        payUntil: s.payUntil,
        description: `1:1 session · ${s.durationMinutes} min`,
      },
    });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Student: the checkout window reported a successful payment. Check it, then confirm the booking.
export const verifyPayment = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s: any = await OneToOneSession.findOne({
      where: { id: String(req.params.id), studentId: req.user!.id },
      include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }],
    } as any);
    if (!s) return fail(res, 404, 'Booking not found.');
    if (s.paymentStatus === 'paid') return res.status(200).json({ success: true, message: 'Payment already confirmed.', data: present(s, false) });
    if (!s.paymentOrderId) return fail(res, 409, 'There is nothing to pay for this booking.');

    const proof = {
      orderId: String(req.body.razorpay_order_id || ''),
      paymentId: String(req.body.razorpay_payment_id || ''),
      signature: String(req.body.razorpay_signature || ''),
    };
    const v = await verifyCheckout(proof, s.amountPaise, s.paymentOrderId);
    if (!v.ok) return res.status(v.status).json({ success: false, code: v.code, message: v.message, recoverable: Boolean(v.recoverable) });

    const r = await confirmPaidSession(s.id, { paymentId: proof.paymentId, signature: proof.signature, method: v.method });
    if (r.outcome === 'late_refund_due') {
      return res.status(409).json({ success: false, code: 'SLOT_LOST', message: 'We received your payment, but the time you chose was taken by someone else. You will be refunded in full.' });
    }
    const done = r.session || s;
    const ready = done.status === 'scheduled';
    return res.status(200).json({
      success: true,
      message: ready ? 'Payment received! Your Join button is ready in 1:1 Sessions.' : 'Payment received! Your booking is confirmed. The Join button will appear as soon as the meeting is ready.',
      zoomError: r.zoomError || null,
      data: present(done, false),
    });
  } catch (error: any) {
    console.error('[1:1] verify payment failed:', error);
    return fail(res, 500, 'We could not confirm the payment just now. If money was taken, your booking will be confirmed automatically.');
  }
};

// Student: which other times can I move this booking to? (same length, only if the rules still allow it)
export const getMoveOptions = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s: any = await OneToOneSession.findOne({ where: { id: String(req.params.id), studentId: req.user!.id } });
    if (!s) return fail(res, 404, 'Booking not found.');
    const info = rescheduleInfo(s);
    let slots: any[] = [];
    if (info.allowed) {
      await releaseExpiredHolds();
      const settings = await getSettings();
      const from = new Date(Date.now() + settings.slots.minNoticeHours * 3600e3);
      const to = new Date(Date.now() + (settings.slots.bookingWindowDays + 1) * 86400e3);
      const rows: any[] = await OneToOneSlot.findAll({
        where: { status: 'open', minutes: s.durationMinutes, startsAt: { [Op.gte]: from, [Op.lte]: to } },
        order: [['startsAt', 'ASC']],
        limit: 400,
      });
      slots = rows.filter((r) => r.id !== s.slotId).map((r) => ({ id: r.id, startsAt: r.startsAt, endsAt: r.endsAt, minutes: r.minutes }));
    }
    return res.status(200).json({ success: true, data: { ...info, currentAt: s.scheduledAt, minutes: s.durationMinutes, slots } });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Student: move my booking to another slot (the payment, the Zoom link and the terms stay as they are)
export const moveMyBooking = async (req: AuthRequest, res: Response): Promise<any> => {
  let claimedId: string | null = null;
  try {
    const studentId = req.user!.id;
    const s: any = await OneToOneSession.findOne({
      where: { id: String(req.params.id), studentId },
      include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }],
    } as any);
    if (!s) return fail(res, 404, 'Booking not found.');
    const info = rescheduleInfo(s);
    if (!info.allowed) return fail(res, 409, info.reason || 'This booking cannot be moved.', 'RESCHEDULE_NOT_ALLOWED');

    const settings = await getSettings();
    const slot: any = await OneToOneSlot.findByPk(String(req.body.slotId || ''));
    if (!slot || slot.status !== 'open') return fail(res, 409, 'That time was just taken. Please pick another slot.', 'SLOT_TAKEN');
    if (slot.id === s.slotId) return fail(res, 409, 'That is your current time. Please pick a different one.');
    if (slot.minutes !== s.durationMinutes) return fail(res, 409, `Please pick a time of the same length (${s.durationMinutes} minutes).`);
    if (new Date(slot.startsAt).getTime() < Date.now() + settings.slots.minNoticeHours * 3600e3) return fail(res, 409, 'That time is too soon. Please pick a later slot.');

    if (!(await claimSlot(slot.id, studentId))) return fail(res, 409, 'That time was just taken. Please pick another slot.', 'SLOT_TAKEN');
    claimedId = slot.id;

    // the Zoom meeting moves with the booking (same link and password)
    if (s.zoomMeetingId && zoom.isZoomConfigured()) {
      try {
        await zoom.updateZoomMeeting(s.zoomMeetingId, {
          topic: `1:1 · ${s.student?.name || 'Student'} · ${s.topic}`,
          agenda: s.details || s.topic,
          startTime: new Date(slot.startsAt),
          durationMinutes: s.durationMinutes,
          style: 'one_to_one',
        });
      } catch (err) {
        console.error('[zoom] could not move the 1:1 meeting:', (err as Error).message);
        await releaseSlot(slot.id).catch(() => {});
        claimedId = null;
        return fail(res, 502, 'We could not move your Zoom meeting just now. Your booking is unchanged. Please try again in a moment.');
      }
    }

    const oldSlotId = s.slotId;
    const oldAt = s.scheduledAt;
    await s.update({
      slotId: slot.id,
      scheduledAt: slot.startsAt,
      requestedAt: slot.startsAt,
      rescheduleCount: (s.rescheduleCount || 0) + 1,
      history: addHistory(s, 'student', 'rescheduled_by_student', `from ${fmtIst(oldAt)}`, slot.startsAt),
    });
    claimedId = null; // the booking owns the new slot now
    await OneToOneSlot.update({ sessionId: s.id } as any, { where: { id: slot.id } });
    await releaseSlot(oldSlotId);

    await notifyAdmins('🔁 1:1 booking moved', `${s.student?.name || 'A student'} moved "${s.topic}" from ${fmtIst(oldAt)} to ${fmtIst(slot.startsAt)}.`);
    await notifyStudent(studentId, '✅ Your 1:1 time was changed', `"${s.topic}" is now on ${fmtIst(slot.startsAt)}. Your Join button and password stay the same.`);
    return res.status(200).json({ success: true, message: 'Done! Your booking was moved. Your Join button and password stay the same.', data: present(s, false) });
  } catch (error: any) {
    console.error('[1:1] move failed:', error);
    if (claimedId) await releaseSlot(claimedId).catch(() => {});
    return fail(res, 500, 'Could not move your booking. Please try again.');
  }
};
