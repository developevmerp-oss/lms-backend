import { OneToOneHistoryEntry } from '../models/oneToOneSession';
import User from '../models/user';
import Notification from '../models/notification';
import * as zoom from './zoom.service';

/** Small helpers shared by every 1:1 flow (requests, slot booking, payments): history, notifications, Zoom. */

export const fmtIst = (d?: Date | string | null): string =>
  d
    ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' IST'
    : '';

/** Can the student move this booking to another slot themselves? From the rules saved with the booking. */
export function rescheduleInfo(o: any, nowMs: number = Date.now()): { allowed: boolean; remaining: number; cutoffHours: number; reason: string } {
  const rule = o.rulesSnapshot?.studentReschedule || { maxTimes: 1, cutoffHours: 4 };
  const remaining = Math.max(0, (rule.maxTimes ?? 1) - (o.rescheduleCount || 0));
  const base = { remaining, cutoffHours: rule.cutoffHours ?? 4 };
  if (o.source !== 'slot' || !['scheduled', 'accepted'].includes(o.status) || !o.scheduledAt) return { allowed: false, ...base, reason: '' };
  if ((rule.maxTimes ?? 1) <= 0) return { allowed: false, ...base, reason: 'Bookings cannot be moved by the student. You can cancel under the refund rules instead.' };
  if (remaining <= 0) return { allowed: false, ...base, reason: `You already used your ${rule.maxTimes === 1 ? 'one' : rule.maxTimes} reschedule${rule.maxTimes === 1 ? '' : 's'}. You can cancel under the refund rules, or ask the admin to move it.` };
  const hours = (new Date(o.scheduledAt).getTime() - nowMs) / 3600e3;
  if (hours < base.cutoffHours) return { allowed: false, ...base, reason: `A booking can only be moved up to ${base.cutoffHours} hours before the class.` };
  return { allowed: true, ...base, reason: '' };
}

export const fmtRupees = (paise: number): string => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });

export function addHistory(s: any, by: 'student' | 'admin' | 'system', action: string, note?: string, time?: Date | null): OneToOneHistoryEntry[] {
  const entry: OneToOneHistoryEntry = { at: new Date().toISOString(), by, action };
  if (note) entry.note = note;
  if (time) entry.time = new Date(time).toISOString();
  return [...(Array.isArray(s.history) ? s.history : []), entry];
}

export async function notifyStudent(studentId: string, title: string, message: string) {
  try {
    await Notification.create({ userId: studentId, title, message, type: 'event', link: '/student/one-to-one', isRead: false } as any);
  } catch (err) {
    console.warn('[1:1] could not notify student:', (err as Error).message);
  }
}

export async function notifyAdmins(title: string, message: string) {
  try {
    const admins: any[] = await User.findAll({ where: { role: 'admin' }, attributes: ['id'] });
    if (admins.length === 0) return;
    await Notification.bulkCreate(
      admins.map((a) => ({ userId: a.id, title, message, type: 'event', link: '/admin/one-to-one', isRead: false })) as any
    );
  } catch (err) {
    console.warn('[1:1] could not notify admins:', (err as Error).message);
  }
}

export type ZoomForSession =
  | { ok: true; joinUrl: string; startUrl: string; meetingId: string; passcode: string }
  | { ok: false; message: string };

/** Creates the private Zoom meeting for a session. Never throws. */
export async function createZoomForSession(s: any): Promise<ZoomForSession> {
  if (!zoom.isZoomConfigured()) {
    return { ok: false, message: 'Zoom is not connected yet. Add your Zoom keys in Admin → Zoom Setup, or paste a meeting link by hand.' };
  }
  try {
    const m = await zoom.createZoomMeeting({
      topic: `1:1 · ${s.student?.name || 'Student'} · ${s.topic}`,
      agenda: s.details || s.topic,
      startTime: new Date(s.scheduledAt),
      durationMinutes: s.durationMinutes,
      style: 'one_to_one',
    });
    return { ok: true, joinUrl: m.joinUrl, startUrl: m.startUrl, meetingId: m.meetingId, passcode: m.passcode || '' };
  } catch (err) {
    console.error('[zoom] create 1:1 meeting failed:', (err as Error).message);
    return { ok: false, message: `Zoom could not create the meeting: ${(err as Error).message}` };
  }
}

