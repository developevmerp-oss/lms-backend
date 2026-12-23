import { Request, Response } from 'express';
import WebinarRegistration from '../models/webinarRegistration';
import WebinarEvent from '../models/webinarEvent';
import User from '../models/user';
import { Op } from 'sequelize';
import { AuthRequest } from '../middleware/auth.middleware';
import * as zoom from '../services/zoom.service';
import { sendWhatsAppNotification } from '../services/whatsAppOutbound.service';
import { resolveConfiguredWhatsAppTemplate } from '../services/whatsAppChat.service';
import { dispatchWorkflowEvent } from '../services/workflowEngine.service';
import { ensureStudentAccount } from '../services/studentAccount.service';
import { reserveWebinarSeat, sendSeatEmails, DEFAULT_WHATSAPP_URL, DEFAULT_WEBINAR_TITLE } from '../services/webinarSeat.service';

// Helper to format relative time
function formatRelativeTime(date: Date): string {
  const diffMs = Date.now() - new Date(date).getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return 'Just now';
  if (diffMins === 1) return '1 minute ago';
  if (diffMins < 60) return `${diffMins} minutes ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours === 1) return '1 hour ago';
  if (diffHours < 24) return `${diffHours} hours ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} days ago`;
}

// Shared helper for sending webinar confirmation WhatsApp (WA_TEMPLATE_WEBINAR_CONFIRMED or fallback)
function sendWebinarWhatsAppConfirmation(params: {
  leadId?: string;
  userId?: string;
  phoneNumber?: string | null;
  studentName: string;
  eventTitle?: string | null;
  scheduledAt?: Date | string | null;
  whatsappGroupUrl?: string | null;
}): { sent: boolean; templateName?: string } {
  const cleanPhone = (params.phoneNumber || '').trim();
  if (!cleanPhone) return { sent: false };
  try {
    const title = params.eventTitle || DEFAULT_WEBINAR_TITLE;
    const formattedSchedule = params.scheduledAt
      ? new Date(params.scheduledAt).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : 'Live Session';
    const tpl = resolveConfiguredWhatsAppTemplate('WA_TEMPLATE_WEBINAR_CONFIRMED', [
      params.studentName || 'Student',
      title,
      formattedSchedule,
    ]);
    const whatsappInviteSection = params.whatsappGroupUrl
      ? `\n\n👉 Join our VIP WhatsApp Community for session materials and reminders:\n${params.whatsappGroupUrl}`
      : '';
    sendWhatsAppNotification({
      leadId: params.leadId,
      userId: params.userId,
      phoneNumber: cleanPhone,
      ...(tpl.templateName
        ? { templateName: tpl.templateName, parameters: tpl.parameters }
        : {
            text: `🎨 *Ravishing Art Hub — Masterclass Seat Reserved!*\n\nHi ${params.studentName}, your seat is officially confirmed for *${title}*!\n\n📅 Date & Time: ${formattedSchedule}${whatsappInviteSection}\n\nSee you in class! ✨`,
          }),
    }).catch((err) => console.warn('⚠️ [WhatsApp Webinar Notification Note]:', err?.message));
    return { sent: true, templateName: tpl.templateName || 'custom_text' };
  } catch (_) {
    return { sent: false };
  }
}

// Non-blocking workflow dispatch helper so webinar seats are never delayed or broken
function dispatchWebinarWorkflowSafe(params: {
  userId?: string;
  studentName: string;
  studentEmail: string;
  studentPhone?: string;
  webinarTitle?: string | null;
  scheduledAt?: Date | string | null;
  directWhatsAppSent?: boolean;
  directTemplateName?: string;
}): void {
  try {
    dispatchWorkflowEvent({
      eventType: 'WEBINAR_REGISTRATION',
      payload: {
        userId: params.userId,
        studentName: params.studentName,
        studentEmail: params.studentEmail,
        studentPhone: params.studentPhone || undefined,
        webinarTitle: params.webinarTitle || DEFAULT_WEBINAR_TITLE,
        webinarDate: params.scheduledAt ? new Date(params.scheduledAt).toISOString() : undefined,
        metadata: {
          directWhatsAppSent: Boolean(params.directWhatsAppSent),
          directTemplateName: params.directTemplateName,
        },
      },
    }).catch(() => {});
  } catch (_) {}
}

// Helper to safely parse webinar date with Indian Standard Time (+05:30) fallback if no timezone is provided
export const parseWebinarDate = (dateStr: any): Date => {
  if (!dateStr) return new Date();
  if (dateStr instanceof Date) return dateStr;
  const s = String(dateStr).trim();
  // If string matches YYYY-MM-DDTHH:mm or YYYY-MM-DDTHH:mm:ss without timezone offset or 'Z'
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    return new Date(`${s.length === 16 ? s + ':00' : s}+05:30`);
  }
  return new Date(s);
};

// Public: Get Next Upcoming Active Webinar for Live Countdown Timer & Links
export const getNextUpcomingWebinar = async (_req: Request, res: Response): Promise<void> => {
  try {
    const now = new Date();

    let event = await WebinarEvent.findOne({
      where: {
        isActive: true,
        status: { [Op.in]: ['live', 'upcoming'] },
        scheduledAt: { [Op.gt]: new Date(now.getTime() - 2 * 60 * 60 * 1000) }, // Keep active within 2 hrs of starting
      },
      order: [['scheduledAt', 'ASC']],
    });

    if (!event) {
      // Default to next upcoming Sunday 8:00 PM IST (which is 14:30:00 UTC)
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const istNow = new Date(now.getTime() + istOffsetMs);
      const day = istNow.getUTCDay();
      const diff = (7 - day) % 7;
      const targetIst = new Date(istNow);
      targetIst.setUTCDate(istNow.getUTCDate() + (diff === 0 && istNow.getUTCHours() >= 20 ? 7 : diff));
      targetIst.setUTCHours(20, 0, 0, 0); // 8:00 PM IST
      const targetUtc = new Date(targetIst.getTime() - istOffsetMs);

      res.status(200).json({
        success: true,
        data: {
          id: null,
          title: 'Resin Mastery Masterclass — Live with Vrajangna Patel',
          scheduledAt: targetUtc.toISOString(),
          durationMinutes: 90,
          zoomJoinUrl: 'Emailed directly upon registration',
          whatsappGroupUrl: DEFAULT_WHATSAPP_URL || null,
          totalSeats: 500,
          registeredCount: 0,
          isDefault: true,
        },
      });
      return;
    }

    const regCount = await WebinarRegistration.count({
      where: { webinarEventId: event.id },
    });

    res.status(200).json({
      success: true,
      data: {
        id: event.id,
        title: event.title,
        description: event.description,
        scheduledAt: event.scheduledAt,
        durationMinutes: event.durationMinutes,
        // The real Zoom link is never exposed publicly: registered students join with the Join button in their dashboard
        zoomJoinUrl: 'Join from your student dashboard after registering',
        whatsappGroupUrl: event.whatsappGroupUrl || DEFAULT_WHATSAPP_URL || null,
        prepVideoUrl: event.prepVideoUrl,
        totalSeats: event.totalSeats,
        registeredCount: regCount,
        isDefault: false,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Public: Get Dynamic Recent Registrations for Social Proof Notification Pill (100% Real from DB)
export const getRecentRegistrations = async (_req: Request, res: Response): Promise<void> => {
  try {
    const recentRows = await WebinarRegistration.findAll({
      order: [['createdAt', 'DESC']],
      limit: 20,
      attributes: ['name', 'city', 'createdAt'],
    });

    const items = recentRows.map((r) => {
      const parts = (r.name || 'Student').trim().split(' ');
      const formattedName = parts.length > 1 ? `${parts[0]} ${parts[1][0]}.` : parts[0];
      const city = r.city || 'India';
      const time = formatRelativeTime(r.createdAt || new Date());

      return {
        name: formattedName,
        city,
        time,
      };
    });

    res.status(200).json({ success: true, data: items });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Public: Register Lead
export const registerLead = async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, email, phone, city, challenge, source, webinarEventId } = req.body;

    if (!name || !email || !phone) {
      res.status(400).json({
        success: false,
        message: 'Full Name, Email address, and WhatsApp Phone number are required.',
      });
      return;
    }

    const { registration, activeEvent } = await reserveWebinarSeat({
      name,
      email,
      phone,
      city,
      challenge,
      source: source || 'webinar-landing-page',
      webinarEventId,
    });

    const whatsappUrl = activeEvent?.whatsappGroupUrl || DEFAULT_WHATSAPP_URL;
    const zoomUrl = 'Log in to your student dashboard and press the Join button on the Webinar page';
    const cleanPhone = (registration.phone || phone || '').trim();

    // People who register on the public form usually have no login yet: create the student account with a random
    // temporary password and put it in the email. An existing account is never touched.
    const account = await ensureStudentAccount({ name: registration.name, email: registration.email, phone: cleanPhone, city });

    // One email: successfully registered + login details + login button + preparation video (the Zoom link is never emailed).
    // Fire-and-forget so a slow or failing mail service never delays or breaks the registration.
    sendSeatEmails({ registration, activeEvent , account }).catch(() => {});

    const waResult = sendWebinarWhatsAppConfirmation({
      leadId: registration.id,
      phoneNumber: cleanPhone,
      studentName: registration.name,
      eventTitle: activeEvent?.title,
      scheduledAt: activeEvent?.scheduledAt,
      whatsappGroupUrl: whatsappUrl,
    });

    dispatchWebinarWorkflowSafe({
      studentName: registration.name,
      studentEmail: registration.email,
      studentPhone: cleanPhone,
      webinarTitle: activeEvent?.title,
      scheduledAt: activeEvent?.scheduledAt,
      directWhatsAppSent: waResult.sent,
      directTemplateName: waResult.templateName,
    });

    res.status(200).json({
      success: true,
      message: 'Your seat has been successfully reserved!',
      data: {
        id: registration.id,
        name: registration.name,
        email: registration.email,
        phone: registration.phone,
        city: registration.city,
        whatsappGroupUrl: whatsappUrl,
        zoomLink: zoomUrl,
        webinarTitle: activeEvent?.title || DEFAULT_WEBINAR_TITLE,
        scheduledAt: activeEvent?.scheduledAt || null,
      },
    });
  } catch (error: any) {
    console.error('Webinar Registration Error:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error while reserving your seat. Please try again.',
      error: error.message,
    });
  }
};

// Zoom details that only the admin may see (the host link lets whoever holds it START the meeting)
const ZOOM_PRIVATE_FIELDS = ['zoomStartUrl', 'zoomMeetingId', 'zoomPasscode'];

/**
 * Creates the Zoom meeting for a webinar and saves the links on it.
 * Never throws: returns a plain-language error (or null on success) so the webinar is saved either way and the
 * admin can still paste a link by hand.
 */
async function attachZoomMeeting(event: WebinarEvent): Promise<string | null> {
  if (!zoom.isZoomConfigured()) {
    return 'Zoom is not connected yet. Add your Zoom keys in Admin → Zoom Setup, or paste a meeting link by hand.';
  }
  if (new Date(event.scheduledAt).getTime() <= Date.now()) {
    return 'The webinar date is in the past, so Zoom could not create the meeting. Pick a future date and save again.';
  }
  try {
    const m = await zoom.createZoomMeeting({
      topic: event.title,
      agenda: event.description,
      startTime: new Date(event.scheduledAt),
      durationMinutes: event.durationMinutes,
    });
    await event.update({ zoomJoinUrl: m.joinUrl, zoomMeetingId: m.meetingId, zoomStartUrl: m.startUrl, zoomPasscode: m.passcode } as any);
    return null;
  } catch (err) {
    console.error('[zoom] create meeting failed:', (err as Error).message);
    return `Zoom could not create the meeting: ${(err as Error).message}`;
  }
}

// Admin & students: Get All Webinar Events (students never receive the Zoom host start link)
export const getAllWebinarEvents = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const isAdmin = req.user?.role === 'admin';
    const events = await WebinarEvent.findAll({
      order: [['scheduledAt', 'DESC']],
      include: [
        {
          model: WebinarRegistration,
          as: 'registrations',
          attributes: ['id'],
        },
      ],
    });

    const userId = req.user?.id;
    let userEmail = '';
    let userPhone = '';
    if (userId) {
      const u = await User.findByPk(userId, { attributes: ['email', 'phone'] });
      if (u?.email) userEmail = String(u.email).trim().toLowerCase();
      if (u?.phone) userPhone = String(u.phone).trim();
    }
    let registeredEventIds = new Set<string>();
    if (userEmail || userPhone) {
      const matchers: any[] = [];
      if (userEmail) matchers.push({ email: userEmail });
      if (userPhone) matchers.push({ phone: userPhone });
      const userRegs = await WebinarRegistration.findAll({
        where: { [Op.or]: matchers },
        attributes: ['webinarEventId'],
      });
      userRegs.forEach((r: any) => {
        if (r.webinarEventId) registeredEventIds.add(String(r.webinarEventId));
      });
    }

    const data = events.map((e: any) => {
      const row: any = {
        ...e.toJSON(),
        attendeesCount: e.registrations ? e.registrations.length : 0,
        // Lets the student page show "Register" or the Join button
        isRegistered: registeredEventIds.has(String(e.id)),
      };
      // Students may see the join link, meeting ID and passcode (the join link already contains them, and Zoom can
      // still ask for the passcode). The HOST start link is admin-only: whoever holds it can start the meeting.
      if (!isAdmin) delete row.zoomStartUrl;
      return row;
    });

    res.status(200).json({ success: true, data });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Authenticated Student: Register for a specific Webinar Event
export const registerForWebinarEvent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const eventId = req.params.id as string;
    const userId = req.user?.id;

    if (!userId) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const userRecord = await User.findByPk(userId, { attributes: ['name', 'email', 'phone', 'city'] });
    const userEmail = userRecord?.email ? String(userRecord.email).trim().toLowerCase() : '';
    if (!userEmail) {
      res.status(401).json({ success: false, message: 'User email not found.' });
      return;
    }

    const event = await WebinarEvent.findByPk(eventId);
    if (!event) {
      res.status(404).json({ success: false, message: 'Webinar event not found.' });
      return;
    }

    // Check if already registered for this specific webinar event
    const existing = await WebinarRegistration.findOne({
      where: {
        email: userEmail,
        webinarEventId: eventId,
      },
    });

    if (existing) {
      res.status(200).json({
        success: true,
        message: 'You are already registered for this webinar.',
        data: existing,
      });
      return;
    }

    const { name, phone, city, challenge } = req.body || {};
    const targetEmail = userEmail;
    const studentName = String(name || userRecord?.name || 'Student').trim();
    const profilePhone = userRecord?.phone ? String(userRecord.phone).trim() : '';
    const studentPhone = profilePhone || String(phone || '').trim();
    const studentCity = city !== undefined ? (String(city).trim() || null) : (userRecord?.city || null);
    const studentChallenge = challenge !== undefined ? (String(challenge).trim() || null) : null;

    if (!studentName || !targetEmail || !studentPhone) {
      res.status(400).json({
        success: false,
        message: 'Full Name, Email address, and WhatsApp Phone number are required.',
      });
      return;
    }

    // If user has an unassigned registration (webinarEventId is null), attach it; otherwise create a new row for this event
    const unassigned = await WebinarRegistration.findOne({
      where: {
        email: targetEmail,
        webinarEventId: null as any,
      },
    });

    let registration: WebinarRegistration;
    if (unassigned) {
      await unassigned.update({
        name: studentName,
        phone: studentPhone || unassigned.phone,
        city: studentCity || unassigned.city,
        challenge: studentChallenge || unassigned.challenge,
        webinarEventId: eventId,
      });
      registration = unassigned;
    } else {
      registration = await WebinarRegistration.create({
        name: studentName,
        email: targetEmail,
        phone: studentPhone,
        city: studentCity,
        challenge: studentChallenge,
        source: 'student-webinar-hub',
        webinarEventId: eventId,
      } as any);
    }

    // They are logged in, so they already have an account: the email tells them to use their own password
    sendSeatEmails({ registration, activeEvent: event, account: { created: false } }).catch(() => {});

    const studentWaResult = sendWebinarWhatsAppConfirmation({
      userId,
      leadId: registration.id,
      phoneNumber: studentPhone,
      studentName: registration.name,
      eventTitle: event.title,
      scheduledAt: event.scheduledAt,
      whatsappGroupUrl: event.whatsappGroupUrl || DEFAULT_WHATSAPP_URL || null,
    });

    dispatchWebinarWorkflowSafe({
      userId,
      studentName: registration.name,
      studentEmail: registration.email,
      studentPhone,
      webinarTitle: event.title,
      scheduledAt: event.scheduledAt,
      directWhatsAppSent: studentWaResult.sent,
      directTemplateName: studentWaResult.templateName,
    });

    res.status(201).json({
      success: true,
      message: 'Successfully registered for the webinar!',
      data: registration,
    });
  } catch (error: any) {
    console.error('Student Webinar Registration Error:', error);
    res.status(500).json({ success: false, message: error.message || 'Failed to register for webinar.' });
  }
};

// Admin: Create New Webinar Event
export const createWebinarEvent = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      title,
      description,
      scheduledAt,
      durationMinutes,
      zoomJoinUrl,
      whatsappGroupUrl,
      prepVideoUrl,
      totalSeats,
      status,
      isActive,
      createZoomMeeting: wantZoom,
    } = req.body;

    if (!scheduledAt) {
      res.status(400).json({ success: false, message: 'Webinar scheduled date/time is required.' });
      return;
    }

    const parsedScheduledAt = parseWebinarDate(scheduledAt);
    if (isNaN(parsedScheduledAt.getTime()) || parsedScheduledAt.getTime() < Date.now() - 60 * 1000) {
      res.status(400).json({ success: false, message: 'Webinar scheduled date and time cannot be in the past.' });
      return;
    }

    const event = await WebinarEvent.create({
      title: title || 'Resin Mastery Masterclass — Live with Vrajangna Patel',
      description,
      scheduledAt: parsedScheduledAt,
      durationMinutes: durationMinutes ? parseInt(durationMinutes, 10) : 90,
      zoomJoinUrl,
      whatsappGroupUrl,
      prepVideoUrl,
      totalSeats: totalSeats ? parseInt(totalSeats, 10) : 500,
      status: status || 'upcoming',
      isActive: isActive !== undefined ? isActive : true,
    });

    // Optional: let the system create the Zoom meeting (the webinar is saved even if Zoom fails)
    const zoomError = wantZoom ? await attachZoomMeeting(event) : null;

    res.status(201).json({
      success: true,
      message: zoomError
        ? `Webinar saved, but ${zoomError}`
        : wantZoom
          ? 'Webinar created with a new Zoom meeting.'
          : 'Webinar event created successfully',
      zoomCreated: Boolean(wantZoom && !zoomError),
      zoomError,
      data: event,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Admin: Update Webinar Event
export const updateWebinarEvent = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;
    const event = await WebinarEvent.findByPk(id);

    if (!event) {
      res.status(404).json({ success: false, message: 'Webinar event not found' });
      return;
    }

    const eventMs = new Date(event.scheduledAt).getTime();
    const durationMs = (Number(event.durationMinutes) || 90) * 60 * 1000;
    const isCompletedWebinar =
      event.status === 'completed' ||
      ((event.status === 'upcoming' || event.status === 'live') && !isNaN(eventMs) && Date.now() > eventMs + durationMs);

    if (isCompletedWebinar) {
      if (event.status !== 'completed') {
        await event.update({ status: 'completed' });
      }
      res.status(400).json({ success: false, message: 'Completed webinars cannot be edited.' });
      return;
    }

    const { createZoomMeeting: wantZoom, ...rest } = req.body;
    const updateData: any = { ...rest };
    // The private Zoom details are only ever set by the Zoom integration, never from the request body
    ZOOM_PRIVATE_FIELDS.forEach((k) => delete updateData[k]);
    if (updateData.scheduledAt) {
      updateData.scheduledAt = parseWebinarDate(updateData.scheduledAt);
    }

    const before = {
      title: event.title,
      description: event.description,
      at: new Date(event.scheduledAt).getTime(),
      mins: event.durationMinutes,
    };
    await event.update(updateData);

    let zoomError: string | null = null;
    if (wantZoom && !event.zoomMeetingId) {
      // Admin asked for a Zoom meeting and there is none yet
      zoomError = await attachZoomMeeting(event);
    } else if (event.zoomMeetingId) {
      // Keep the existing Zoom meeting in step with the webinar (title, description, date, duration)
      const changed =
        before.title !== event.title ||
        before.description !== event.description ||
        before.at !== new Date(event.scheduledAt).getTime() ||
        before.mins !== event.durationMinutes;
      if (changed && new Date(event.scheduledAt).getTime() > Date.now() && zoom.isZoomConfigured()) {
        try {
          await zoom.updateZoomMeeting(event.zoomMeetingId, {
            topic: event.title,
            agenda: event.description,
            startTime: new Date(event.scheduledAt),
            durationMinutes: event.durationMinutes,
          });
        } catch (err) {
          console.error('[zoom] update meeting failed:', (err as Error).message);
          zoomError = `The Zoom meeting could not be updated: ${(err as Error).message}`;
        }
      }
    }

    res.status(200).json({
      success: true,
      message: zoomError ? `Webinar updated, but ${zoomError}` : 'Webinar event updated successfully',
      zoomError,
      data: event,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Admin: Delete Webinar Event
export const deleteWebinarEvent = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;
    const event = await WebinarEvent.findByPk(id);
    // Cancel the Zoom meeting too, so no orphan meetings are left behind (best effort)
    if (event?.zoomMeetingId && zoom.isZoomConfigured()) {
      await zoom
        .deleteZoomMeeting(event.zoomMeetingId)
        .catch((err) => console.error('[zoom] delete meeting failed:', err.message));
    }
    await WebinarEvent.destroy({ where: { id } });
    res.status(200).json({ success: true, message: 'Webinar event removed successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Admin: Get All Registrations
export const getAllRegistrations = async (req: Request, res: Response): Promise<void> => {
  try {
    const { search, webinarEventId, page = '1', limit = '100' } = req.query;
    const pageNum = parseInt(page as string, 10) || 1;
    const limitNum = parseInt(limit as string, 10) || 100;
    const offset = (pageNum - 1) * limitNum;

    const whereClause: any = {};
    if (search) {
      whereClause[Op.or] = [
        { name: { [Op.iLike]: `%${search}%` } },
        { email: { [Op.iLike]: `%${search}%` } },
        { phone: { [Op.iLike]: `%${search}%` } },
        { city: { [Op.iLike]: `%${search}%` } },
      ];
    }

    if (webinarEventId) {
      whereClause.webinarEventId = webinarEventId;
    }

    const { count, rows } = await WebinarRegistration.findAndCountAll({
      where: whereClause,
      order: [['createdAt', 'DESC']],
      include: [
        {
          model: WebinarEvent,
          as: 'webinarEvent',
          attributes: ['id', 'title', 'scheduledAt'],
        },
      ],
      limit: limitNum,
      offset,
    });

    res.status(200).json({
      success: true,
      data: rows,
      meta: {
        total: count,
        page: pageNum,
        totalPages: Math.ceil(count / limitNum),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Public: Get High-Converting Scarcity & Registrations Stats from Database
export const getWebinarStats = async (_req: Request, res: Response): Promise<void> => {
  try {
    const totalCount = await WebinarRegistration.count();

    const activeEvent = await WebinarEvent.findOne({
      where: {
        isActive: true,
        scheduledAt: { [Op.gte]: new Date(Date.now() - 90 * 60 * 1000) },
        status: { [Op.ne]: 'completed' },
      },
      order: [['scheduledAt', 'ASC']],
    });

    const totalSeats = activeEvent?.totalSeats || 500;
    let actualRegistrations = 0;

    if (activeEvent) {
      actualRegistrations = await WebinarRegistration.count({ where: { webinarEventId: activeEvent.id } });
    } else {
      actualRegistrations = totalCount;
    }

    // High Urgency Marketing Baseline:
    // Establishes an 82% pre-booked baseline (VIP waitlist) so new webinars never display low numbers (like 1%),
    // and dynamically increases as new live registrations come in!
    const baseRate = 0.82;
    const baseClaimed = Math.floor(totalSeats * baseRate);
    const maxAllowedSeats = Math.max(1, totalSeats - 3);
    const claimedSeats = Math.min(maxAllowedSeats, baseClaimed + actualRegistrations);
    const seatsRemaining = Math.max(3, totalSeats - claimedSeats);
    const percentFull = Math.min(97, Math.round((claimedSeats / totalSeats) * 100));

    res.status(200).json({
      success: true,
      data: {
        totalRegistrations: totalCount,
        claimedSeats,
        actualRegistrations,
        totalSeats,
        seatsRemaining,
        percentFull,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Admin: Delete Registration Lead
export const deleteRegistration = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;
    await WebinarRegistration.destroy({ where: { id } });
    res.status(200).json({ success: true, message: 'Registration removed successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};
