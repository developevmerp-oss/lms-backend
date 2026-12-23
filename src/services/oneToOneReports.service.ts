import { Op } from 'sequelize';
import OneToOneSession from '../models/oneToOneSession';
import OneToOneRefund from '../models/oneToOneRefund';
import OneToOneInvoice from '../models/oneToOneInvoice';
import User from '../models/user';

/** Numbers for the admin: classes by outcome, money in and out, and a CSV of every class in the period. */

const PAID_STATES = ['paid', 'partially_refunded', 'refunded'];
const STATUSES = ['requested', 'rescheduled', 'accepted', 'awaiting_payment', 'scheduled', 'completed', 'student_missed', 'admin_missed', 'needs_review', 'rejected', 'declined', 'cancelled', 'expired'];
const DAY = 86400e3;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type Range = { from: string; to: string; start: Date; end: Date };

const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

/** "YYYY-MM-DD" to "YYYY-MM-DD" in Indian time. Defaults to the last 30 days. Throws a readable error. */
export function parseRange(fromRaw?: unknown, toRaw?: unknown, now: Date = new Date()): Range {
  const to = typeof toRaw === 'string' && toRaw ? toRaw : istDay(now);
  const from = typeof fromRaw === 'string' && fromRaw ? fromRaw : istDay(new Date(now.getTime() - 29 * DAY));
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new Error('Dates must look like 2026-12-31.');
  const start = new Date(`${from}T00:00:00+05:30`);
  const end = new Date(`${to}T23:59:59.999+05:30`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new Error('That is not a real date.');
  if (end < start) throw new Error('The end date is before the start date.');
  if (end.getTime() - start.getTime() > 366 * DAY) throw new Error('Please pick a period of one year or less.');
  return { from, to, start, end };
}

export async function buildReport(range: Range) {
  const inRange = (field: string) => ({ [field]: { [Op.gte]: range.start, [Op.lte]: range.end } });
  const classes: any[] = await OneToOneSession.findAll({ where: inRange('scheduledAt') } as any);
  const paidRows: any[] = await OneToOneSession.findAll({ where: inRange('paidAt') } as any);
  const refundRows: any[] = await OneToOneRefund.findAll({ where: { status: 'processed', ...inRange('processedAt') } } as any);
  const open: any[] = await OneToOneSession.findAll({ where: { refundDuePaise: { [Op.gt]: 0 } } } as any);
  const docs: any[] = await OneToOneInvoice.findAll({ where: inRange('createdAt') } as any);

  const byStatus: Record<string, number> = {};
  STATUSES.forEach((s) => (byStatus[s] = 0));
  classes.forEach((c) => (byStatus[c.status] = (byStatus[c.status] || 0) + 1));

  const grossPaise = paidRows.filter((p) => PAID_STATES.includes(p.paymentStatus)).reduce((a, p) => a + (p.amountPaise || 0), 0);
  const refundedPaise = refundRows.reduce((a, r) => a + (r.amountPaise || 0), 0);
  const decided = byStatus.completed + byStatus.student_missed + byStatus.admin_missed;

  const days = new Map<string, { date: string; classes: number; grossPaise: number; refundedPaise: number }>();
  const slot = (date: string) => {
    if (!days.has(date)) days.set(date, { date, classes: 0, grossPaise: 0, refundedPaise: 0 });
    return days.get(date)!;
  };
  classes.forEach((c) => (slot(istDay(new Date(c.scheduledAt))).classes += 1));
  paidRows.filter((p) => PAID_STATES.includes(p.paymentStatus)).forEach((p) => (slot(istDay(new Date(p.paidAt))).grossPaise += p.amountPaise || 0));
  refundRows.forEach((r) => (slot(istDay(new Date(r.processedAt))).refundedPaise += r.amountPaise || 0));

  return {
    range: { from: range.from, to: range.to },
    classes: {
      total: classes.length,
      byStatus,
      free: classes.filter((c) => !(c.amountPaise > 0)).length,
      paid: classes.filter((c) => c.amountPaise > 0).length,
      attendancePercent: decided > 0 ? Math.round((byStatus.completed / decided) * 100) : null,
    },
    money: {
      grossPaise,
      refundedPaise,
      netPaise: grossPaise - refundedPaise,
      payments: paidRows.filter((p) => PAID_STATES.includes(p.paymentStatus)).length,
      refundsOwedPaise: open.reduce((a, s) => a + (s.refundDuePaise || 0), 0),
    },
    documents: {
      invoicesIssued: docs.filter((d) => d.kind === 'invoice' && d.status === 'issued').length,
      creditNotesIssued: docs.filter((d) => d.kind === 'credit_note' && d.status === 'issued').length,
      waitingApproval: docs.filter((d) => d.status === 'requested').length,
    },
    byDay: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** A spreadsheet cell that can never run as a formula when opened in Excel. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const rupees = (p: number) => (p / 100).toFixed(2);

export async function buildCsv(range: Range): Promise<string> {
  const rows: any[] = await OneToOneSession.findAll({
    where: { scheduledAt: { [Op.gte]: range.start, [Op.lte]: range.end } },
    include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }],
    order: [['scheduledAt', 'ASC']],
  } as any);
  const ids = rows.map((r) => r.id);
  const invoices: any[] = ids.length ? await OneToOneInvoice.findAll({ where: { sessionId: { [Op.in]: ids }, kind: 'invoice', status: 'issued' } } as any) : [];
  const head = ['Class time (IST)', 'Student', 'Email', 'Topic', 'Minutes', 'Status', 'How it was decided', 'Paid (INR)', 'Refunded (INR)', 'Refund still owed (INR)', 'Payment id', 'Invoice number'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    const inv = invoices.find((i) => i.sessionId === r.id);
    lines.push(
      [
        new Date(r.scheduledAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
        r.student?.name || '',
        r.student?.email || '',
        r.topic,
        r.durationMinutes,
        r.status,
        r.resolution || '',
        PAID_STATES.includes(r.paymentStatus) ? rupees(r.amountPaise || 0) : '0.00',
        rupees(r.refundRequestedPaise || 0),
        rupees(r.refundDuePaise || 0),
        r.paymentId || '',
        inv?.number || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return lines.join('\r\n') + '\r\n';
}
