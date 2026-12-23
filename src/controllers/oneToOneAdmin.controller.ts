import { Response } from 'express';
import { Op } from 'sequelize';
import OneToOneSlot from '../models/oneToOneSlot';
import OneToOneSession from '../models/oneToOneSession';
import User from '../models/user';
import { AuthRequest } from '../middleware/auth.middleware';
import { getSettings, saveSettings, SettingsError, LEVEL_CODES } from '../services/oneToOneSettings.service';
import { planSlots, createPlannedSlots, releaseExpiredHolds } from '../services/oneToOneSlots.service';
import { parseIstDate } from '../utils/istDate';

/** Admin side of 1:1 slots: settings and the slot calendar (single slots, bulk creation for a week / month / range). */

const fail = (res: Response, status: number, message: string) => res.status(status).json({ success: false, message });
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 186;
const MAX_BULK_SLOTS = 2500;

/* ------------------------------------------------------------------ settings */

export const getAdminSettings = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    return res.status(200).json({ success: true, data: await getSettings(), levels: LEVEL_CODES });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

export const saveAdminSettings = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const saved = await saveSettings(req.body);
    return res.status(200).json({ success: true, message: 'Settings saved.', data: saved });
  } catch (error: any) {
    if (error instanceof SettingsError) return fail(res, 400, error.message);
    console.error('[1:1] save settings failed:', error);
    return fail(res, 500, 'Could not save the settings. Please try again.');
  }
};

/* ------------------------------------------------------------------ the slot calendar */

// ?from=YYYY-MM-DD&to=YYYY-MM-DD (Indian dates). Default: today and the next 14 days.
export const adminListSlots = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    await releaseExpiredHolds();
    const fromStr = String(req.query.from || '');
    const toStr = String(req.query.to || '');
    const from = /^\d{4}-\d{2}-\d{2}$/.test(fromStr) ? parseIstDate(`${fromStr}T00:00`) : new Date(Date.now() - 3600e3);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(toStr) ? parseIstDate(`${toStr}T23:59`) : new Date(Date.now() + 15 * 86400e3);

    const slots: any[] = await OneToOneSlot.findAll({
      where: { startsAt: { [Op.gte]: from, [Op.lte]: to } },
      order: [['startsAt', 'ASC']],
      limit: 1500,
    });
    const sessionIds = slots.map((s) => s.sessionId).filter(Boolean);
    const sessions: any[] = sessionIds.length
      ? await OneToOneSession.findAll({ where: { id: { [Op.in]: sessionIds } }, include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] })
      : [];
    const byId = new Map(sessions.map((s) => [s.id, s]));

    return res.status(200).json({
      success: true,
      data: slots.map((s) => {
        const ses = s.sessionId ? byId.get(s.sessionId) : null;
        return {
          id: s.id,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          minutes: s.minutes,
          isFree: s.isFree,
          status: s.status,
          booking: ses
            ? { id: ses.id, topic: ses.topic, status: ses.status, studentName: ses.student?.name || 'Student', studentEmail: ses.student?.email || '' }
            : null,
        };
      }),
    });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

// Mark an open slot free (or paid again), or block / unblock it
export const adminUpdateSlot = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const slot: any = await OneToOneSlot.findByPk(String(req.params.id));
    if (!slot) return fail(res, 404, 'Slot not found.');

    if (req.body.isFree !== undefined) {
      if (slot.status !== 'open') return fail(res, 409, 'Only an open slot can be switched between free and paid. Someone is already booking or has booked this one.');
      await slot.update({ isFree: Boolean(req.body.isFree) });
    }
    if (req.body.blocked !== undefined) {
      if (req.body.blocked) {
        if (slot.status !== 'open') return fail(res, 409, 'Only an open slot can be blocked. To remove a booked class, cancel it from the bookings list.');
        await slot.update({ status: 'blocked' });
      } else {
        if (slot.status !== 'blocked') return fail(res, 409, 'This slot is not blocked.');
        await slot.update({ status: 'open' });
      }
    }
    return res.status(200).json({ success: true, data: { id: slot.id, isFree: slot.isFree, status: slot.status } });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

const dayCount = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400e3) + 1;

// Create many slots at once: a date range (this week, this month, any dates), the weekdays, a time window and a session length.
export const adminBulkCreateSlots = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const from = String(req.body.from || '');
    const to = String(req.body.to || '');
    const startTime = String(req.body.startTime || '');
    const endTime = String(req.body.endTime || '');
    const minutes = Math.round(Number(req.body.minutes));
    const weekdays: number[] = Array.isArray(req.body.weekdays) ? Array.from(new Set<number>(req.body.weekdays.map((d: any) => Math.round(Number(d))))) : [];

    if (!DATE.test(from) || !DATE.test(to) || Number.isNaN(Date.parse(`${from}T00:00:00Z`)) || Number.isNaN(Date.parse(`${to}T00:00:00Z`))) return fail(res, 400, 'Please choose the first and last date.');
    if (to < from) return fail(res, 400, 'The last date must not be before the first date.');
    if (dayCount(from, to) > MAX_RANGE_DAYS) return fail(res, 400, 'Please choose at most six months at a time.');
    if (!weekdays.length || weekdays.some((d) => !(d >= 0 && d <= 6))) return fail(res, 400, 'Please choose at least one day of the week.');
    if (!HHMM.test(startTime) || !HHMM.test(endTime)) return fail(res, 400, 'Please enter the start and end time like 18:00.');
    if (toMin(endTime) <= toMin(startTime)) return fail(res, 400, 'The end time must be after the start time.');
    if (!(minutes >= 10 && minutes <= 240)) return fail(res, 400, 'The session length must be between 10 and 240 minutes.');
    if (toMin(endTime) - toMin(startTime) < minutes) return fail(res, 400, `${startTime} to ${endTime} is shorter than one ${minutes}-minute session.`);

    const settings = await getSettings();
    const planned = planSlots({ from, to, weekdays, startTime, endTime, minutes, gapMinutes: settings.slots.gapMinutes });
    if (!planned.length) return fail(res, 400, 'No upcoming slots fit that pattern. Check the dates, days and times (times in the past are skipped).');
    if (planned.length > MAX_BULK_SLOTS) return fail(res, 400, `That would create ${planned.length} slots. Please choose a shorter period (up to ${MAX_BULK_SLOTS} at a time).`);

    const { created, skipped } = await createPlannedSlots(planned, Boolean(req.body.isFree));
    return res.status(201).json({
      success: true,
      message: created
        ? `${created} slot${created === 1 ? '' : 's'} created${skipped ? `. ${skipped} skipped because ${skipped === 1 ? 'it overlaps' : 'they overlap'} an existing slot` : ''}.`
        : 'Nothing new was created: every slot in that pattern already exists.',
      data: { created, skipped },
    });
  } catch (error: any) {
    console.error('[1:1] bulk slot creation failed:', error);
    return fail(res, 500, 'Could not create the slots. Please try again.');
  }
};

// Remove the open slots in a date range (a holiday, a week off). Booked and held slots are never touched.
export const adminClearSlots = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const from = String(req.body.from || '');
    const to = String(req.body.to || '');
    if (!DATE.test(from) || !DATE.test(to) || to < from) return fail(res, 400, 'Please choose the first and last date.');
    if (dayCount(from, to) > MAX_RANGE_DAYS) return fail(res, 400, 'Please choose at most six months at a time.');
    const start = new Date(Math.max(parseIstDate(`${from}T00:00`).getTime(), Date.now()));
    const end = parseIstDate(`${to}T23:59:59`);
    const statuses = req.body.includeBlocked ? ['open', 'blocked'] : ['open'];
    const removed = await OneToOneSlot.destroy({ where: { status: { [Op.in]: statuses }, startsAt: { [Op.gte]: start, [Op.lte]: end } } });
    return res.status(200).json({
      success: true,
      message: removed ? `${removed} open slot${removed === 1 ? '' : 's'} removed. Booked slots were left alone.` : 'There were no open slots to remove in that period.',
      data: { removed },
    });
  } catch (error: any) {
    console.error('[1:1] clear slots failed:', error);
    return fail(res, 500, 'Could not remove the slots. Please try again.');
  }
};

// One extra slot
export const adminAddSlot = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const startsAt = parseIstDate(req.body.startsAt);
    const minutes = Math.round(Number(req.body.minutes));
    if (Number.isNaN(startsAt.getTime())) return fail(res, 400, 'Please choose the date and time.');
    if (startsAt.getTime() < Date.now() + 5 * 60e3) return fail(res, 400, 'Please choose a time in the future.');
    if (!(minutes >= 10 && minutes <= 240)) return fail(res, 400, 'The session length must be between 10 and 240 minutes.');
    const endsAt = new Date(startsAt.getTime() + minutes * 60e3);

    const clash: any = await OneToOneSlot.findOne({ where: { startsAt: { [Op.lt]: endsAt }, endsAt: { [Op.gt]: startsAt } } });
    if (clash) return fail(res, 409, 'That time overlaps another slot.');

    const slot: any = await OneToOneSlot.create({ startsAt, endsAt, minutes, isFree: Boolean(req.body.isFree) });
    return res.status(201).json({ success: true, message: 'Slot added.', data: { id: slot.id } });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};

export const adminDeleteSlot = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const slot: any = await OneToOneSlot.findByPk(String(req.params.id));
    if (!slot) return fail(res, 404, 'Slot not found.');
    if (!['open', 'blocked'].includes(slot.status)) return fail(res, 409, 'This slot has a booking. Cancel the booking first.');
    await slot.destroy();
    return res.status(200).json({ success: true, message: 'Slot removed.' });
  } catch (error: any) {
    return fail(res, 500, error.message);
  }
};
