import { Op } from 'sequelize';
import OneToOneSession from '../models/oneToOneSession';
import User from '../models/user';
import { addHistory, notifyAdmins, notifyStudent, fmtIst, fmtRupees } from './oneToOneCore.service';
import { processDueRefund } from './oneToOneRefunds.service';

/**
 * Missed classes.
 *
 * Evidence (recorded when the buttons are pressed, never taken from the browser's word alone):
 *   studentJoinedAt   the student pressed Join (only counted from 30 minutes before the class until it ends)
 *   hostStartedAt     the admin pressed "Start as host" (same window)
 *
 * The minute job decides once the late limit (default 15 minutes, saved with the booking) has passed:
 *   both came                       -> completed when the class time is over
 *   student came, admin did not     -> admin missed:  full refund after the admin approves (or at once, if so set)
 *   admin came, student did not     -> student missed: refund per the saved rule (default none)
 *   nobody pressed anything         -> needs review (the admin decides with the evidence)
 *   a paid class that never got a meeting link -> treated as an admin miss
 * A student can report a problem after a class (within the report window); that also goes to review.
 */

export const JOIN_OPENS_MIN = 30; // clicks count from this many minutes before the class
const DEFAULT_LATE_MIN = 15;
const DEFAULT_REPORT_HOURS = 24;

export type ReviewReason = 'nobody_came' | 'admin_absent' | 'student_report';
export type Outcome = 'completed' | 'student_missed' | 'admin_missed';

const ms = (min: number) => min * 60e3;
const rule = (s: any) => s.rulesSnapshot || {};
const lateMin = (s: any) => Number(rule(s).lateMinutes) > 0 ? Number(rule(s).lateMinutes) : DEFAULT_LATE_MIN;
const startMs = (s: any) => new Date(s.scheduledAt).getTime();
const endMs = (s: any) => startMs(s) + ms(s.durationMinutes || 30);
const pct = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Math.min(100, Math.max(0, Math.round(Number(v)))) : fallback);

/** Is "now" inside the period where a Join / Start click counts as showing up? */
export function inAttendanceWindow(s: any, now: number = Date.now()): boolean {
  if (!s.scheduledAt) return false;
  return now >= startMs(s) - ms(JOIN_OPENS_MIN) && now <= endMs(s);
}

/** Student pressed Join. Only the first press inside the window is kept. */
export async function logStudentJoin(sessionId: string, studentId: string, now: Date = new Date()): Promise<{ logged: boolean }> {
  const s: any = await OneToOneSession.findByPk(sessionId);
  if (!s || s.studentId !== studentId || s.status !== 'scheduled' || !inAttendanceWindow(s, now.getTime())) return { logged: false };
  if (s.studentJoinedAt) return { logged: false };
  const [n] = (await OneToOneSession.update({ studentJoinedAt: now } as any, { where: { id: sessionId, status: 'scheduled', studentJoinedAt: null } })) as [number];
  return { logged: n === 1 };
}

/** Admin pressed "Start as host". */
export async function logHostStart(sessionId: string, now: Date = new Date()): Promise<{ logged: boolean }> {
  const s: any = await OneToOneSession.findByPk(sessionId);
  if (!s || s.status !== 'scheduled' || !inAttendanceWindow(s, now.getTime())) return { logged: false };
  if (s.hostStartedAt) return { logged: false };
  const [n] = (await OneToOneSession.update({ hostStartedAt: now } as any, { where: { id: sessionId, status: 'scheduled', hostStartedAt: null } })) as [number];
  return { logged: n === 1 };
}

/** Owes the student `percent` of what was paid, minus whatever was already refunded or is already owed. Sends it. */
async function refundUpTo(session: any, percent: number, reason: string): Promise<number> {
  if (session.paymentStatus === 'none' || !(session.amountPaise > 0) || percent <= 0) return 0;
  const target = Math.floor((session.amountPaise * percent) / 100);
  const already = (session.refundRequestedPaise || 0) + (session.refundDuePaise || 0);
  const more = Math.min(target - already, session.amountPaise - already);
  if (!(more > 0)) return 0;
  await OneToOneSession.update({ refundDuePaise: (session.refundDuePaise || 0) + more } as any, { where: { id: session.id } });
  await processDueRefund(session.id, { reason });
  return more;
}

const studentName = (s: any) => s.student?.name || 'The student';

/** The student-facing wording of a finished-class decision. */
function studentLine(outcome: Outcome, s: any, paise: number, percent: number): { title: string; body: string } {
  const topic = `"${s.topic}" (${fmtIst(s.scheduledAt)})`;
  if (outcome === 'completed') return { title: '✅ Your 1:1 class is marked complete', body: `${topic} is marked as completed.${paise > 0 ? ` ${fmtRupees(paise)} is being refunded to your original payment method.` : ''}` };
  if (outcome === 'admin_missed') {
    return {
      title: '🙏 Sorry, we missed your 1:1 class',
      body: `We were not there for ${topic}.${paise > 0 ? ` ${fmtRupees(paise)} (${percent}%) is being refunded to your original payment method.` : ''} You can book another time.`,
    };
  }
  return {
    title: '⏰ Your 1:1 class was missed',
    body: `You did not join ${topic} within ${lateMin(s)} minutes.${paise > 0 ? ` ${fmtRupees(paise)} (${percent}%) is being refunded.` : s.amountPaise > 0 ? ' As per the booking rules, no refund is due.' : ''} If this is wrong, you can report a problem on the 1:1 page.`,
  };
}

/** Closes a class with a final outcome. Returns false when somebody else already moved it. */
async function finish(
  s: any,
  from: string[],
  outcome: Outcome,
  opts: { by: 'system' | 'admin'; percent: number; note?: string; resolution: string }
): Promise<boolean> {
  const [won] = (await OneToOneSession.update(
    { status: outcome, resolution: opts.resolution, evaluatedAt: new Date() } as any,
    { where: { id: s.id, status: { [Op.in]: from } } }
  )) as [number];
  if (won !== 1) return false;
  const fresh: any = await OneToOneSession.findByPk(s.id, { include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any);
  const row = fresh || s;
  await row.update({ history: addHistory(row, opts.by, outcome === 'completed' ? 'completed' : outcome, opts.note) });
  const paise = await refundUpTo(
    row,
    opts.percent,
    outcome === 'admin_missed' ? 'the class was missed by the teacher' : outcome === 'student_missed' ? 'the student missed the class' : 'decided by the admin'
  );
  const line = studentLine(outcome, row, paise, opts.percent);
  await notifyStudent(row.studentId, line.title, line.body);
  return true;
}

async function sendToReview(s: any, reason: ReviewReason, note: string): Promise<boolean> {
  const [won] = (await OneToOneSession.update(
    { status: 'needs_review', reviewReason: reason, evaluatedAt: new Date() } as any,
    { where: { id: s.id, status: { [Op.in]: ['scheduled', 'accepted'] } } }
  )) as [number];
  if (won !== 1) return false;
  const fresh: any = await OneToOneSession.findByPk(s.id);
  if (fresh) await fresh.update({ history: addHistory(fresh, 'system', 'needs_review', note) });
  await notifyAdmins('🔎 A 1:1 class needs your decision', `${studentName(s)} - "${s.topic}" (${fmtIst(s.scheduledAt)}): ${note}`);
  return true;
}

/** The minute job: decides every class whose late limit has passed. Returns how many classes it moved. */
export async function evaluateClasses(now: Date = new Date()): Promise<number> {
  const nowMs = now.getTime();
  const rows: any[] = await OneToOneSession.findAll({
    where: { status: { [Op.in]: ['scheduled', 'accepted'] }, scheduledAt: { [Op.lte]: now } },
    include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }],
  } as any);

  let moved = 0;
  for (const s of rows) {
    if (!s.scheduledAt) continue;
    const lateAt = startMs(s) + ms(lateMin(s));
    const r = rule(s);
    const approval = r.adminMissedNeedsApproval !== false;
    const adminPct = pct(r.adminMissedPercent, 100);
    const studentPct = pct(r.studentMissedPercent, 0);

    // A class that never got its meeting: the student could not have come
    if (s.status === 'accepted') {
      if (nowMs < lateAt) continue;
      const ok = approval
        ? await sendToReview(s, 'admin_absent', 'the class time passed and no meeting link was created')
        : await finish(s, ['accepted'], 'admin_missed', { by: 'system', percent: adminPct, note: 'No meeting link was created', resolution: 'admin_missed' });
      if (ok) moved++;
      continue;
    }

    const studentOn = s.studentJoinedAt && new Date(s.studentJoinedAt).getTime() <= lateAt;
    const hostOn = s.hostStartedAt && new Date(s.hostStartedAt).getTime() <= lateAt;

    if (studentOn && hostOn) {
      // Both came: done when the booked time is over
      if (nowMs >= endMs(s) && (await finish(s, ['scheduled'], 'completed', { by: 'system', percent: 0, resolution: 'attended', note: 'Both joined' }))) moved++;
      continue;
    }
    if (nowMs < lateAt) continue; // still within the grace time

    let ok = false;
    if (studentOn && !hostOn) {
      ok = approval
        ? await sendToReview(s, 'admin_absent', 'the student joined but the host did not start the class')
        : await finish(s, ['scheduled'], 'admin_missed', { by: 'system', percent: adminPct, note: 'The host did not start the class', resolution: 'admin_missed' });
    } else if (!studentOn && hostOn) {
      ok = await finish(s, ['scheduled'], 'student_missed', { by: 'system', percent: studentPct, note: `The student did not join within ${lateMin(s)} minutes`, resolution: 'student_missed' });
    } else {
      ok = await sendToReview(s, 'nobody_came', 'neither the student nor the host joined');
    }
    if (ok) moved++;
  }
  return moved;
}

/** The admin decides a class that needs review. `percent` overrides the saved rule. */
export async function resolveReview(
  sessionId: string,
  outcome: Outcome,
  opts: { percent?: number | null; note?: string }
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const s: any = await OneToOneSession.findByPk(sessionId, { include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any);
  if (!s) return { ok: false, status: 404, message: 'Session not found.' };
  if (s.status !== 'needs_review') return { ok: false, status: 409, message: 'This class is not waiting for a decision.' };
  const r = rule(s);
  const fallback = outcome === 'admin_missed' ? pct(r.adminMissedPercent, 100) : outcome === 'student_missed' ? pct(r.studentMissedPercent, 0) : 0;
  const percent = opts.percent === null || opts.percent === undefined ? fallback : pct(opts.percent, fallback);
  const done = await finish(s, ['needs_review'], outcome, { by: 'admin', percent, note: opts.note || undefined, resolution: 'manual' });
  if (!done) return { ok: false, status: 409, message: 'This class was just updated by someone else. Please refresh.' };
  return { ok: true };
}

export type ReportInfo = { allowed: boolean; reason: string; hours: number };

/** Can the student report a problem with this class right now? */
export function reportInfo(s: any, nowMs: number = Date.now()): ReportInfo {
  const hours = Number(rule(s).reportWindowHours) > 0 ? Number(rule(s).reportWindowHours) : DEFAULT_REPORT_HOURS;
  const base = { hours };
  if (!['completed', 'student_missed'].includes(s.status) || !s.scheduledAt) return { allowed: false, reason: '', ...base };
  if (s.reportedAt) return { allowed: false, reason: 'You already reported a problem with this class.', ...base };
  if (nowMs > endMs(s) + ms(hours * 60)) return { allowed: false, reason: `Problems can be reported up to ${hours} hours after the class.`, ...base };
  return { allowed: true, reason: '', ...base };
}

/** The student says the class was not delivered as booked: it goes to the admin with what the student wrote. */
export async function reportProblem(
  sessionId: string,
  studentId: string,
  message: string
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const s: any = await OneToOneSession.findByPk(sessionId, { include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any);
  if (!s || s.studentId !== studentId) return { ok: false, status: 404, message: 'Session not found.' };
  const info = reportInfo(s);
  if (!info.allowed) return { ok: false, status: 409, message: info.reason || 'A problem cannot be reported for this class.' };
  const text = message.trim().slice(0, 1000);
  if (text.length < 10) return { ok: false, status: 400, message: 'Please describe what went wrong (at least 10 characters).' };

  const [won] = (await OneToOneSession.update(
    { status: 'needs_review', reviewReason: 'student_report', studentReport: text, reportedAt: new Date() } as any,
    { where: { id: sessionId, status: { [Op.in]: ['completed', 'student_missed'] }, reportedAt: null } }
  )) as [number];
  if (won !== 1) return { ok: false, status: 409, message: 'This class was just updated. Please refresh and try again.' };
  const fresh: any = await OneToOneSession.findByPk(sessionId);
  if (fresh) await fresh.update({ history: addHistory(fresh, 'student', 'reported', text) });
  await notifyAdmins('📣 A student reported a 1:1 problem', `${studentName(s)} - "${s.topic}" (${fmtIst(s.scheduledAt)}): ${text.slice(0, 200)}`);
  await notifyStudent(studentId, '📨 We got your report', `The admin will look at "${s.topic}" and answer you soon.`);
  return { ok: true };
}
