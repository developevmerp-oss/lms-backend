import { Op } from 'sequelize';
import OneToOneSession from '../models/oneToOneSession';
import User from '../models/user';
import { getSettings } from './oneToOneSettings.service';
import { notifyAdmins, notifyStudent, fmtIst } from './oneToOneCore.service';
import { sendMail } from './email.service';
import { siteUrl } from './welcomeEmail';

/**
 * Reminders before a class (times are set in 1:1 Settings, 24 hours and 1 hour by default).
 * Each reminder is sent once: it is claimed with a conditional update before anything is sent.
 * The student gets an in-app notice and an email with a button to open their dashboard. The email never carries the
 * Zoom link (the Join button in the dashboard is the only way in). The admin is reminded at the last reminder.
 * A class booked inside a reminder's window gets no reminder for it: the booking confirmation just said the same.
 */

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function reminderEmail(name: string, topic: string, when: string, soon: boolean, lateMinutes: number): { subject: string; html: string } {
  const url = `${siteUrl()}/student/one-to-one`;
  return {
    subject: soon ? `Starting soon: your 1:1 class "${topic}"` : `Reminder: your 1:1 class "${topic}"`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;padding:20px;color:#1c1917">
<h2 style="margin:0 0 8px;color:#c4431d">${soon ? 'Your class starts soon' : 'Your 1:1 class is coming up'}</h2>
<p style="margin:0 0 12px">Hi ${esc(name || 'there')},</p>
<p style="margin:0 0 12px"><strong>${esc(topic)}</strong><br>${esc(when)}</p>
<p style="margin:0 0 16px;font-size:14px;color:#57534e">Log in and press <strong>Join</strong> in your 1:1 Sessions page. Please join within ${lateMinutes} minutes of the start time, otherwise the class counts as missed.</p>
<p style="margin:0 0 8px"><a href="${esc(url)}" style="background:#c4431d;color:#fff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:bold;display:inline-block">Open 1:1 Sessions</a></p>
</div>`,
  };
}

/** Sends every reminder that is due. Returns how many classes got one. */
export async function sendReminders(now: Date = new Date()): Promise<number> {
  const settings = await getSettings();
  const r = settings.reminders;
  if (!r.enabled) return 0;
  const horizon = new Date(now.getTime() + r.firstHours * 3600e3);
  const rows: any[] = await OneToOneSession.findAll({
    where: { status: 'scheduled', scheduledAt: { [Op.gt]: now, [Op.lte]: horizon } },
    include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }],
  } as any);

  let sent = 0;
  for (const s of rows) {
    const hours = (new Date(s.scheduledAt).getTime() - now.getTime()) / 3600e3;
    const confirmedAt = new Date(s.paidAt || s.createdAt || now).getTime();
    const late = Number(s.rulesSnapshot?.lateMinutes) || settings.lateMinutes;
    const when = fmtIst(s.scheduledAt);
    const name = s.student?.name || '';

    if (hours <= r.lastHours) {
      if (s.lastReminderAt) continue;
      const [won] = (await OneToOneSession.update({ lastReminderAt: now, firstReminderAt: s.firstReminderAt || now } as any, { where: { id: s.id, status: 'scheduled', lastReminderAt: null } })) as [number];
      if (won !== 1) continue;
      const mins = Math.max(1, Math.round(hours * 60));
      await notifyStudent(s.studentId, '⏰ Your 1:1 class starts soon', `"${s.topic}" starts in about ${mins} minutes (${when}). Open 1:1 Sessions and press Join.`);
      await notifyAdmins('⏰ 1:1 class starting soon', `${name || 'A student'} - "${s.topic}" starts in about ${mins} minutes (${when}). Press "Start as host" within ${late} minutes.`);
      if (r.sendEmail && s.student?.email) {
        const m = reminderEmail(name, s.topic, when, true, late);
        await sendMail({ to: s.student.email, subject: m.subject, html: m.html }).catch((e) => console.warn('[1:1 reminder] email failed:', (e as Error).message));
      }
      sent++;
    } else if (!s.firstReminderAt) {
      const [won] = (await OneToOneSession.update({ firstReminderAt: now } as any, { where: { id: s.id, status: 'scheduled', firstReminderAt: null } })) as [number];
      if (won !== 1) continue;
      // booked inside the window: the confirmation was the reminder
      if (new Date(s.scheduledAt).getTime() - confirmedAt < r.firstHours * 3600e3) continue;
      await notifyStudent(s.studentId, '🔔 Reminder: your 1:1 class is coming up', `"${s.topic}" is on ${when}. Open 1:1 Sessions at that time and press Join.`);
      if (r.sendEmail && s.student?.email) {
        const m = reminderEmail(name, s.topic, when, false, late);
        await sendMail({ to: s.student.email, subject: m.subject, html: m.html }).catch((e) => console.warn('[1:1 reminder] email failed:', (e as Error).message));
      }
      sent++;
    }
  }
  return sent;
}
