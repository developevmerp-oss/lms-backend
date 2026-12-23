import { Response } from 'express';
import { Op } from 'sequelize';
import OneToOneSession, { OneToOneHistoryEntry } from '../models/oneToOneSession';
import User from '../models/user';
import Notification from '../models/notification';
import { AuthRequest } from '../middleware/auth.middleware';
import * as zoom from '../services/zoom.service';
import { parseIstDate } from '../utils/istDate';
import { releaseSlot } from '../services/oneToOneSlots.service';
import { addHistory, notifyStudent, notifyAdmins, createZoomForSession, fmtRupees, rescheduleInfo } from '../services/oneToOneCore.service';
import { processDueRefund, recordManualRefund } from '../services/oneToOneRefunds.service';
import OneToOneRefund from '../models/oneToOneRefund';
import { cancelRefund, flagRefundDue } from '../services/oneToOnePayments.service';
import PaymentTransaction from '../models/paymentTransaction';
import { listForStudent } from '../services/oneToOneInvoices.service';
import { getSettings } from '../services/oneToOneSettings.service';
import { logStudentJoin, logHostStart, resolveReview, reportProblem, reportInfo } from '../services/oneToOneAttendance.service';

// kept as exports so the booking controller can keep importing them from here
export { addHistory, notifyStudent, notifyAdmins, createZoomForSession };

/**
 * 1:1 classes.
 *  student: request a time -> sees the admin's answer -> accepts / declines a proposed new time -> joins on Zoom
 *  admin:   accept / reject (reason) / propose another time -> "Create class" makes the Zoom meeting
 */

const OPEN_LIMIT = 3; // a student can have at most this many requests waiting at once
const MIN_MINUTES = 15;
const MAX_MINUTES = 120;
const text = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const fmt = (d?: Date | string | null) =>
  d
    ? new Date(d).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }) + ' IST'
    : '';

const STUDENT_ATTRS = ['id', 'name', 'email', 'phone', 'avatarUrl', 'membershipLevel'];

/** What the screens receive. The Zoom HOST start link is admin-only; the join link / passcode only once scheduled. */
export function present(s: any, isAdmin: boolean) {
  const o = s.toJSON ? s.toJSON() : { ...s };
  const live = o.status === 'scheduled';
  const out: any = {
    id: o.id,
    studentId: o.studentId,
    topic: o.topic,
    details: o.details,
    durationMinutes: o.durationMinutes,
    requestedAt: o.requestedAt,
    proposedAt: o.proposedAt,
    scheduledAt: o.scheduledAt,
    status: o.status,
    adminNote: o.adminNote,
    studentNote: o.studentNote,
    history: o.history || [],
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    source: o.source || 'request',
    slotId: o.slotId || null,
    isFree: Boolean(o.isFree),
    listPricePaise: o.listPricePaise ?? null,
    discountPercent: o.discountPercent || 0,
    amountPaise: o.amountPaise || 0,
    paymentStatus: o.paymentStatus || 'none',
    termsVersion: o.termsVersion ?? null,
    rescheduleCount: o.rescheduleCount || 0,
    payUntil: o.payUntil || null,
    paidAt: o.paidAt || null,
    refundDuePaise: o.refundDuePaise || 0,
    refundRequestedPaise: o.refundRequestedPaise || 0,
    refundStatus: o.refundStatus || 'none',
    proposalExpiresAt: o.proposalExpiresAt || null,
    studentJoinedAt: o.studentJoinedAt || null,
    lateMinutes: o.rulesSnapshot?.lateMinutes ?? 15,
    resolution: o.resolution || null,
    reviewReason: o.reviewReason || null,
    studentReport: o.studentReport || null,
    reportedAt: o.reportedAt || null,
    zoomJoinUrl: live || (isAdmin && o.zoomJoinUrl) ? o.zoomJoinUrl : null,
    zoomMeetingId: live || (isAdmin && o.zoomMeetingId) ? o.zoomMeetingId : null,
    zoomPasscode: live || (isAdmin && o.zoomPasscode) ? o.zoomPasscode : null,
  };
  if (!isAdmin) {
    out.reschedule = rescheduleInfo(o);
    out.report = reportInfo(o);
  }
  if (isAdmin) {
    out.zoomStartUrl = o.zoomStartUrl || null;
    out.hostStartedAt = o.hostStartedAt || null;
    out.evaluatedAt = o.evaluatedAt || null;
    out.student = o.student || null;
    out.paymentId = o.paymentId || null; // so a refund can be found in the Razorpay dashboard
  }
  return out;
}

const fail = (res: Response, status: number, message: string) => res.status(status).json({ success: false, message });

/* ============================================================== STUDENT */

// Student: ask for a 1:1 class
export const requestSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const studentId = req.user!.id;
    const topic = text(req.body.topic, 200);
    const details = text(req.body.details, 2000);
    const requestedAt = parseIstDate(req.body.requestedAt);
    const minutes = Math.round(Number(req.body.durationMinutes) || 30);

    if (!topic) return fail(res, 400, 'Please tell us what you want to discuss.');
    if (isNaN(requestedAt.getTime())) return fail(res, 400, 'Please choose a date and time.');
    if (requestedAt.getTime() < Date.now() + 30 * 60 * 1000) {
      return fail(res, 400, 'Please choose a time at least 30 minutes from now.');
    }
    if (minutes < MIN_MINUTES || minutes > MAX_MINUTES) {
      return fail(res, 400, `The session length must be between ${MIN_MINUTES} and ${MAX_MINUTES} minutes.`);
    }

    const open = await OneToOneSession.count({
      where: { studentId, status: { [Op.in]: ['requested', 'rescheduled', 'accepted'] } },
    });
    if (open >= OPEN_LIMIT) {
      return fail(res, 400, `You already have ${OPEN_LIMIT} requests waiting. Please wait for a reply before sending another.`);
    }

    const session = await OneToOneSession.create({
      studentId,
      topic,
      details,
      durationMinutes: minutes,
      requestedAt,
      status: 'requested',
      history: [{ at: new Date().toISOString(), by: 'student', action: 'requested', note: details || undefined, time: requestedAt.toISOString() }],
    });

    const student: any = await User.findByPk(studentId, { attributes: ['name'] });
    await notifyAdmins('🧑‍🏫 New 1:1 class request', `${student?.name || 'A student'} asked for a 1:1 on "${topic}" at ${fmt(requestedAt)}.`);

    return res.status(201).json({ success: true, message: 'Request sent. You will be notified when the admin replies.', data: present(session, false) });
  } catch (error: any) {
    console.error('[1:1] request failed:', error);
    return fail(res, 500, 'Could not send your request. Please try again.');
  }
};

// Student: my sessions
export const getMySessions = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const rows = await OneToOneSession.findAll({ where: { studentId: req.user!.id }, order: [['createdAt', 'DESC']] });
    const docs = await listForStudent(req.user!.id);
    const settings = await getSettings();
    return res.status(200).json({
      success: true,
      data: rows.map((r) => ({ ...present(r, false), documents: docs.filter((d) => d.sessionId === r.id) })),
      meta: { invoicesEnabled: settings.invoices.enabled },
    });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Student: accept or decline the time the admin proposed
export const respondToReschedule = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s: any = await OneToOneSession.findOne({ where: { id: String(req.params.id), studentId: req.user!.id } });
    if (!s) return fail(res, 404, 'Session not found.');
    if (s.status !== 'rescheduled' || !s.proposedAt) return fail(res, 409, 'There is no new time waiting for your answer.');

    const accept = req.body.accept === true || req.body.accept === 'true';
    const reason = text(req.body.reason, 1000);
    const student: any = await User.findByPk(req.user!.id, { attributes: ['name'] });
    const name = student?.name || 'The student';

    if (accept) {
      if (new Date(s.proposedAt).getTime() < Date.now()) return fail(res, 409, 'That time has already passed. Please ask the admin for a new time.');
      // A class that already has a Zoom meeting keeps it: the meeting is moved to the new time and stays ready to join
      const hadMeeting = Boolean(s.zoomMeetingId);
      let zoomNote = '';
      if (hadMeeting && zoom.isZoomConfigured()) {
        try {
          await zoom.updateZoomMeeting(s.zoomMeetingId, {
            topic: `1:1 · ${student?.name || 'Student'} · ${s.topic}`,
            agenda: s.details || s.topic,
            startTime: new Date(s.proposedAt),
            durationMinutes: s.durationMinutes,
            style: 'one_to_one',
          });
        } catch (e) {
          console.error('[zoom] could not move the 1:1 meeting:', (e as Error).message);
          zoomNote = ' The Zoom meeting time could not be updated, but its link still works.';
        }
      }
      await s.update({
        scheduledAt: s.proposedAt,
        status: hadMeeting ? 'scheduled' : 'accepted',
        proposalExpiresAt: null,
        studentNote: reason || null,
        history: addHistory(s, 'student', 'accepted_new_time', reason, s.proposedAt),
      });
      // The class moves away from its slot: put the old slot back on sale
      if (s.slotId) {
        await releaseSlot(s.slotId);
        await s.update({ slotId: null });
      }
      await notifyAdmins(
        '✅ 1:1 new time accepted',
        `${name} accepted ${fmt(s.proposedAt)} for "${s.topic}". ${hadMeeting ? 'The Zoom meeting now uses the new time.' : 'You can create the class now.'}${zoomNote}`
      );
      return res.status(200).json({
        success: true,
        message: hadMeeting ? 'Great! The new time is confirmed. Your Join button is ready.' : 'Great! The time is confirmed. We will share the Join button once the class is created.',
        data: present(s, false),
      });
    }

    if (!reason) return fail(res, 400, 'Please write a short reason for declining.');
    if (s.zoomMeetingId && zoom.isZoomConfigured()) {
      await zoom.deleteZoomMeeting(s.zoomMeetingId).catch((e) => console.error('[zoom] delete 1:1 meeting failed:', e.message));
    }
    await s.update({
      status: 'declined',
      proposalExpiresAt: null,
      studentNote: reason,
      zoomJoinUrl: null,
      zoomStartUrl: null,
      zoomMeetingId: null,
      zoomPasscode: null,
      history: addHistory(s, 'student', 'declined_new_time', reason, s.proposedAt),
    });
    await releaseSlot(s.slotId);
    const refundNote = s.paymentStatus === 'paid' && (s.amountPaise || 0) > 0;
    if (refundNote) {
      s.student = student;
      await flagRefundDue(s, s.amountPaise || 0, 'student declined the new time'); // the admin changed the time, so everything goes back
    }
    await notifyAdmins('❌ 1:1 new time declined', `${name} declined ${fmt(s.proposedAt)} for "${s.topic}". Reason: ${reason}`);
    const afterDecline: any = refundNote ? await OneToOneSession.findByPk(s.id) : null;
    const declineDelayed = Boolean(afterDecline && (afterDecline.refundDuePaise || 0) > 0);
    return res.status(200).json({
      success: true,
      message: refundNote
        ? declineDelayed
          ? `You declined the new time. Your full refund of ${fmtRupees(s.amountPaise || 0)} is delayed. We are working on it and will tell you as soon as it is sent.`
          : `You declined the new time. Your full refund of ${fmtRupees(s.amountPaise || 0)} is being sent to your original payment method.`
        : 'You declined the new time. You can send a fresh request any time.',
      data: present(s, false),
    });
  } catch (error: any) {
    console.error('[1:1] respond failed:', error);
    return fail(res, 500, 'Could not save your answer. Please try again.');
  }
};

// Student: cancel a request / confirmed session
export const cancelMySession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s: any = await OneToOneSession.findOne({ where: { id: String(req.params.id), studentId: req.user!.id } });
    if (!s) return fail(res, 404, 'Session not found.');
    if (!['requested', 'rescheduled', 'accepted', 'scheduled', 'awaiting_payment'].includes(s.status)) return fail(res, 409, 'This session can no longer be cancelled.');

    const reason = text(req.body.reason, 1000);
    // from the rules saved with the booking; but if the admin has asked to change the time, everything goes back
    const refund = s.status === 'rescheduled' && s.paymentStatus === 'paid' ? { percent: 100, paise: s.amountPaise || 0 } : cancelRefund(s);
    if (s.zoomMeetingId && zoom.isZoomConfigured()) {
      await zoom.deleteZoomMeeting(s.zoomMeetingId).catch((e) => console.error('[zoom] delete 1:1 meeting failed:', e.message));
    }
    await s.update({
      status: 'cancelled',
      studentNote: reason || s.studentNote,
      zoomJoinUrl: null,
      zoomStartUrl: null,
      zoomMeetingId: null,
      zoomPasscode: null,
      history: addHistory(s, 'student', 'cancelled', reason),
    });
    await releaseSlot(s.slotId);
    if (s.paymentOrderId && s.paymentStatus === 'pending') {
      // cancelled while waiting to pay: the unpaid order is closed
      await PaymentTransaction.update({ status: 'cancelled', failureReason: 'Cancelled by the student before payment' } as any, { where: { orderId: s.paymentOrderId, status: 'pending' } }).catch(() => {});
    }
    const student: any = await User.findByPk(req.user!.id, { attributes: ['name'] });
    s.student = student;
    if (refund.paise > 0) await flagRefundDue(s, refund.paise, `student cancelled, ${refund.percent}% under the refund rules`);
    await notifyAdmins('🚫 1:1 class cancelled', `${student?.name || 'A student'} cancelled "${s.topic}".${reason ? ` Reason: ${reason}` : ''}`);
    const paid = s.paymentStatus === 'paid' && (s.amountPaise || 0) > 0;
    const after: any = refund.paise > 0 ? await OneToOneSession.findByPk(s.id) : null;
    const delayed = Boolean(after && (after.refundDuePaise || 0) > 0); // Razorpay did not take the refund just now
    return res.status(200).json({
      success: true,
      message: paid
        ? refund.paise > 0
          ? delayed
            ? `Cancelled. Your refund of ${fmtRupees(refund.paise)} (${refund.percent}%) is delayed. We are working on it and will tell you as soon as it is sent.`
            : `Cancelled. A refund of ${fmtRupees(refund.paise)} (${refund.percent}%) is being sent to your original payment method.`
          : 'Cancelled. No refund applies at this time, under the cancellation rules you accepted.'
        : 'Cancelled.',
      refundPaise: refund.paise,
      data: present(s, false),
    });
  } catch (error: any) {
    return fail(res, 500, 'Could not cancel. Please try again.');
  }
};

// Student: what would I get back if I cancel right now? (shown in the cancel window before they confirm)
export const getCancelPreview = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s: any = await OneToOneSession.findOne({ where: { id: String(req.params.id), studentId: req.user!.id } });
    if (!s) return fail(res, 404, 'Session not found.');
    const paid = s.paymentStatus === 'paid' && (s.amountPaise || 0) > 0;
    const r = s.status === 'rescheduled' && paid ? { percent: 100, paise: s.amountPaise || 0 } : cancelRefund(s);
    const hours = Math.max(0, (new Date(s.scheduledAt || s.requestedAt).getTime() - Date.now()) / 3600e3);
    return res.status(200).json({ success: true, data: { paid, paidPaise: paid ? s.amountPaise : 0, percent: r.percent, refundPaise: r.paise, hoursBefore: Math.round(hours * 10) / 10 } });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

/* ============================================================== ADMIN */

// Admin: every session (optionally ?status=requested,accepted)
export const getAllSessions = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const statuses = text(req.query.status as string, 200)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const rows = await OneToOneSession.findAll({
      where: statuses.length ? { status: { [Op.in]: statuses } } : {},
      order: [['createdAt', 'DESC']],
      include: [{ model: User, as: 'student', attributes: STUDENT_ATTRS }],
    });
    const ids = rows.map((r: any) => r.id);
    const refunds: any[] = ids.length ? await OneToOneRefund.findAll({ where: { sessionId: { [Op.in]: ids } }, order: [['createdAt', 'ASC']] }) : [];
    return res.status(200).json({
      success: true,
      data: rows.map((r: any) => ({
        ...present(r, true),
        refunds: refunds
          .filter((x) => x.sessionId === r.id)
          .map((x) => ({ id: x.id, amountPaise: x.amountPaise, status: x.status, reason: x.reason, initiatedBy: x.initiatedBy, failureReason: x.failureReason, razorpayRefundId: x.razorpayRefundId, createdAt: x.createdAt })),
      })),
    });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

async function loadForAdmin(id: string) {
  return (await OneToOneSession.findByPk(id, { include: [{ model: User, as: 'student', attributes: STUDENT_ATTRS }] })) as any;
}

// Admin: accept the time the student asked for
export const acceptSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (s.status !== 'requested') return fail(res, 409, 'Only a new request can be accepted.');
    if (new Date(s.requestedAt).getTime() < Date.now()) return fail(res, 409, 'The requested time has already passed. Propose a new time instead.');

    const note = text(req.body.note, 1000);
    await s.update({ status: 'accepted', scheduledAt: s.requestedAt, adminNote: note || null, history: addHistory(s, 'admin', 'accepted', note, s.requestedAt) });
    await notifyStudent(s.studentId, '✅ Your 1:1 class is accepted', `Your 1:1 on "${s.topic}" is accepted for ${fmt(s.requestedAt)}. The Join button appears here once the class is created.`);
    return res.status(200).json({ success: true, message: 'Accepted. Press "Create class" to make the Zoom meeting.', data: present(s, true) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin: reject with a reason (an already scheduled class is cancelled and its Zoom meeting removed)
export const rejectSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (!['requested', 'rescheduled', 'accepted', 'scheduled', 'awaiting_payment'].includes(s.status)) return fail(res, 409, 'This session is already closed.');

    const reason = text(req.body.reason, 1000);
    if (!reason) return fail(res, 400, 'Please write a reason. The student will see it.');

    const wasScheduled = s.status === 'scheduled';
    if (s.zoomMeetingId && zoom.isZoomConfigured()) {
      await zoom.deleteZoomMeeting(s.zoomMeetingId).catch((e) => console.error('[zoom] delete 1:1 meeting failed:', e.message));
    }
    await s.update({
      status: wasScheduled ? 'cancelled' : 'rejected',
      adminNote: reason,
      zoomJoinUrl: null,
      zoomStartUrl: null,
      zoomMeetingId: null,
      zoomPasscode: null,
      history: addHistory(s, 'admin', wasScheduled ? 'cancelled' : 'rejected', reason),
    });
    await releaseSlot(s.slotId);
    if (s.paymentOrderId && s.paymentStatus === 'pending') {
      await PaymentTransaction.update({ status: 'cancelled', failureReason: 'Cancelled by the admin before payment' } as any, { where: { orderId: s.paymentOrderId, status: 'pending' } }).catch(() => {});
    }
    // The admin cancelled a paid booking: the student gets everything back
    if (s.paymentStatus === 'paid') await flagRefundDue(s, s.amountPaise || 0, 'cancelled by the admin');
    await notifyStudent(
      s.studentId,
      wasScheduled ? '🚫 Your 1:1 class was cancelled' : '❌ Your 1:1 request was not accepted',
      `"${s.topic}": ${reason}`
    );
    return res.status(200).json({ success: true, message: wasScheduled ? 'Class cancelled and the student was told.' : 'Rejected. The student can see your reason.', data: present(s, true) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin: propose another time
export const rescheduleSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (!['requested', 'rescheduled', 'accepted', 'scheduled'].includes(s.status)) return fail(res, 409, 'This session can no longer be rescheduled here. Cancel it and ask the student to send a new request.');

    const proposedAt = parseIstDate(req.body.proposedAt);
    if (isNaN(proposedAt.getTime())) return fail(res, 400, 'Please choose the new date and time.');
    if (proposedAt.getTime() < Date.now() + 30 * 60 * 1000) return fail(res, 400, 'Please choose a time at least 30 minutes from now.');
    const note = text(req.body.note, 1000);

    // The student has 24 hours to answer, or until the original time if that comes first
    const originalAt = new Date(s.scheduledAt || s.requestedAt || Date.now() + 24 * 3600e3).getTime();
    const proposalExpiresAt = new Date(Math.min(Date.now() + 24 * 3600e3, originalAt));
    await s.update({
      status: 'rescheduled',
      proposedAt,
      // a class that already has a time and a meeting keeps them until the student answers
      scheduledAt: s.status === 'scheduled' ? s.scheduledAt : null,
      proposalExpiresAt,
      adminNote: note || null,
      history: addHistory(s, 'admin', 'rescheduled', note, proposedAt),
    });
    await notifyStudent(
      s.studentId,
      '🔁 New time suggested for your 1:1 class',
      `The admin suggests ${fmt(proposedAt)} for "${s.topic}".${note ? ` Note: ${note}` : ''} Please accept or decline.`
    );
    return res.status(200).json({ success: true, message: 'New time sent. The student can accept or decline it.', data: present(s, true) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin: "Create class" -> makes the Zoom meeting for an accepted session (or saves a hand-pasted link)
export const createClassForSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (s.status !== 'accepted' || !s.scheduledAt) return fail(res, 409, 'Accept the session first, then create the class.');
    if (new Date(s.scheduledAt).getTime() <= Date.now()) return fail(res, 409, 'The agreed time has already passed. Propose a new time.');

    const manualUrl = text(req.body.joinUrl, 2000);
    let joinUrl = '';
    let startUrl = '';
    let meetingId = '';
    let passcode = '';

    if (manualUrl) {
      if (!/^https?:\/\//i.test(manualUrl)) return fail(res, 400, 'The meeting link must start with https://');
      joinUrl = manualUrl;
      passcode = text(req.body.passcode, 100);
    } else {
      if (!zoom.isZoomConfigured()) {
        return fail(res, 400, 'Zoom is not connected yet. Add your Zoom keys in Admin → Zoom Setup, or paste a meeting link by hand.');
      }
      try {
        const m = await zoom.createZoomMeeting({
          topic: `1:1 · ${s.student?.name || 'Student'} · ${s.topic}`,
          agenda: s.details || s.topic,
          startTime: new Date(s.scheduledAt),
          durationMinutes: s.durationMinutes,
          style: 'one_to_one',
        });
        joinUrl = m.joinUrl;
        startUrl = m.startUrl;
        meetingId = m.meetingId;
        passcode = m.passcode || '';
      } catch (err) {
        console.error('[zoom] create 1:1 meeting failed:', (err as Error).message);
        return fail(res, 502, `Zoom could not create the meeting: ${(err as Error).message}`);
      }
    }

    await s.update({
      status: 'scheduled',
      zoomJoinUrl: joinUrl,
      zoomStartUrl: startUrl || null,
      zoomMeetingId: meetingId || null,
      zoomPasscode: passcode || null,
      history: addHistory(s, 'admin', 'class_created', undefined, s.scheduledAt),
    });
    await notifyStudent(s.studentId, '🎥 Your 1:1 class is ready', `Your 1:1 on "${s.topic}" is set for ${fmt(s.scheduledAt)}. Open 1:1 Sessions and press Join at the time.`);
    return res.status(200).json({ success: true, message: 'Class created. The student now sees the Join button.', data: present(s, true) });
  } catch (error: any) {
    console.error('[1:1] create class failed:', error);
    return fail(res, 500, error.message);
  }
};

// Admin: the refund was made by hand (outside the software), for example from the Razorpay dashboard
export const markRefundSent = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (!((s.refundDuePaise || 0) > 0)) return fail(res, 409, 'There is no refund waiting for this session.');
    const sent = await recordManualRefund(s.id);
    await s.update({ history: addHistory(s, 'admin', 'refund_sent', `${fmtRupees(sent)} refunded by hand`) });
    await notifyStudent(s.studentId, '💸 Your refund was sent', `${fmtRupees(sent)} for "${s.topic}" was sent back to your original payment method. It can take a few working days to show.`);
    const fresh = await loadForAdmin(s.id);
    return res.status(200).json({ success: true, message: 'Marked as refunded. The student was told.', data: present(fresh, true) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin: try a failed refund again
export const retryRefund = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (!((s.refundDuePaise || 0) > 0)) return fail(res, 409, 'Nothing is owed on this session.');
    const r = await processDueRefund(s.id, { reason: 'Retried by the admin', initiatedBy: 'admin' });
    const fresh = await loadForAdmin(s.id);
    if (r.ok) return res.status(200).json({ success: true, message: `Refund of ${fmtRupees(r.paise)} sent to Razorpay.`, data: present(fresh, true) });
    return res.status(502).json({ success: false, message: `Razorpay did not accept the refund: ${r.message}`, data: present(fresh, true) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin: mark a finished session
export const completeSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const s = await loadForAdmin(String(req.params.id));
    if (!s) return fail(res, 404, 'Session not found.');
    if (s.status !== 'scheduled') return fail(res, 409, 'Only a created class can be marked completed.');
    await s.update({ status: 'completed', resolution: 'manual', evaluatedAt: new Date(), history: addHistory(s, 'admin', 'completed') });
    return res.status(200).json({ success: true, message: 'Marked as completed.', data: present(s, true) });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

/* ---------------------------------------------------------------- attendance, review and reports (missed classes) */

// Student pressed Join: the click is recorded as evidence (the page still opens Zoom whatever this answers)
export const logJoin = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const r = await logStudentJoin(String(req.params.id), req.user!.id);
    return res.status(200).json({ success: true, data: r });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin pressed "Start as host"
export const logStart = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const r = await logHostStart(String(req.params.id));
    return res.status(200).json({ success: true, data: r });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Admin: decide a class that needs review
export const resolveSession = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const outcome = String(req.body?.outcome || '');
    if (!['completed', 'student_missed', 'admin_missed'].includes(outcome)) return fail(res, 400, 'Choose what happened: completed, student missed or admin missed.');
    const raw = req.body?.refundPercent;
    let percent: number | null = null;
    if (raw !== undefined && raw !== null && raw !== '') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) return fail(res, 400, 'The refund percent must be between 0 and 100.');
      percent = n;
    }
    const r = await resolveReview(String(req.params.id), outcome as any, { percent, note: text(req.body?.note, 500) });
    if (!r.ok) return fail(res, r.status, r.message);
    const s = await loadForAdmin(String(req.params.id));
    return res.status(200).json({ success: true, message: 'Decision saved.', data: s ? present(s, true) : null });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Student: report a problem with a class that already happened
export const reportClassProblem = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const r = await reportProblem(String(req.params.id), req.user!.id, text(req.body?.message, 1000));
    if (!r.ok) return fail(res, r.status, r.message);
    const s: any = await OneToOneSession.findOne({ where: { id: String(req.params.id), studentId: req.user!.id } });
    return res.status(200).json({ success: true, message: 'Thank you. The admin will review it.', data: s ? present(s, false) : null });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};
