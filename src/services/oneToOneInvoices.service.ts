import { Op } from 'sequelize';
import OneToOneInvoice from '../models/oneToOneInvoice';
import OneToOneSession from '../models/oneToOneSession';
import User from '../models/user';
import { getSettings } from './oneToOneSettings.service';
import { notifyAdmins, notifyStudent, fmtIst, fmtRupees } from './oneToOneCore.service';
import { sendMail } from './email.service';

/**
 * Optional GST invoices and credit notes for paid 1:1 sessions. Nothing is issued by itself:
 *   - the student asks for an invoice (billing name, optional GSTIN and address) -> the admin approves or rejects it
 *   - when money is refunded on an invoiced session, a credit note is prepared for the refunded amount -> the admin approves it
 * Approving gives the document its number. An issued document is never edited.
 * The amount the student paid is treated as including GST; the tax is worked out backwards from it.
 */

const PAID_STATES = ['paid', 'partially_refunded', 'refunded'];
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export type InvoiceResult<T = OneToOneInvoice> = { ok: true; data: T } | { ok: false; status: number; message: string };
const bad = (status: number, message: string) => ({ ok: false as const, status, message });

/** Splits a GST-inclusive amount into the taxable value and the tax. */
export function splitGst(totalPaise: number, ratePercent: number): { taxablePaise: number; gstPaise: number } {
  if (!(ratePercent > 0)) return { taxablePaise: totalPaise, gstPaise: 0 };
  const taxablePaise = Math.round((totalPaise * 100) / (100 + ratePercent));
  return { taxablePaise, gstPaise: totalPaise - taxablePaise };
}

/** Indian financial year of a date, e.g. "2026-27" (April to March, by Indian time). */
export function financialYear(d: Date = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 3600e3);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function invoiceable(session: any): boolean {
  return Boolean(session && PAID_STATES.includes(session.paymentStatus) && (session.amountPaise || 0) > 0 && session.paymentId);
}

const describe = (s: any) => `1:1 consultation, ${s.durationMinutes} minutes, ${fmtIst(s.scheduledAt || s.requestedAt)}`;

/* ---------------------------------------------------------------- student: ask for an invoice */

export async function requestInvoice(
  sessionId: string,
  studentId: string,
  input: { billingName?: unknown; gstin?: unknown; address?: unknown }
): Promise<InvoiceResult> {
  const settings = await getSettings();
  if (!settings.invoices.enabled) return bad(409, 'Invoices are not available right now.');
  const s: any = await OneToOneSession.findByPk(sessionId);
  if (!s || s.studentId !== studentId) return bad(404, 'Session not found.');
  if (!invoiceable(s)) return bad(409, 'An invoice can only be made for a class you paid for.');

  const billingName = clean(input.billingName, 150);
  if (billingName.length < 2) return bad(400, 'Please enter the name for the invoice.');
  const gstin = clean(input.gstin, 20).toUpperCase();
  if (gstin && !GSTIN.test(gstin)) return bad(400, 'That GST number does not look right. It has 15 letters and digits, for example 27ABCDE1234F1Z5.');
  const address = clean(input.address, 400);
  if (gstin && address.length < 5) return bad(400, 'Please add your address when you give a GST number.');

  const existing: any[] = await OneToOneInvoice.findAll({ where: { sessionId, kind: 'invoice' } });
  if (existing.some((x) => x.status === 'requested')) return bad(409, 'You already asked for an invoice. The admin will approve it soon.');
  if (existing.some((x) => x.status === 'issued')) return bad(409, 'The invoice for this class was already issued.');

  const rate = Number(s.rulesSnapshot?.gstRate ?? settings.invoices.gstRate) || 0;
  const tax = splitGst(s.amountPaise, rate);
  const row = await OneToOneInvoice.create({
    sessionId,
    studentId,
    kind: 'invoice',
    status: 'requested',
    totalPaise: s.amountPaise,
    ...tax,
    gstRate: rate,
    billingName,
    billingGstin: gstin || null,
    billingAddress: address || null,
    description: describe(s),
    requestedAt: new Date(),
  } as any);
  await notifyAdmins('🧾 Invoice requested', `${billingName} asked for an invoice of ${fmtRupees(s.amountPaise)} for "${s.topic}". Approve it in 1:1 Consultations → Invoices.`);
  return { ok: true, data: row };
}

/* ---------------------------------------------------------------- admin: approve / reject */

async function nextNumber(kind: 'invoice' | 'credit_note', prefix: string, at: Date): Promise<string> {
  const fy = financialYear(at);
  const stem = kind === 'invoice' ? `${prefix}/${fy}/` : `${prefix}/CN/${fy}/`;
  const rows: any[] = await OneToOneInvoice.findAll({ where: { kind, number: { [Op.like]: `${stem}%` } }, attributes: ['number'] } as any);
  let max = 0;
  for (const r of rows) {
    const n = parseInt(String(r.number || '').slice(stem.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${stem}${String(max + 1).padStart(4, '0')}`;
}

export async function approveInvoice(id: string): Promise<InvoiceResult> {
  const settings = await getSettings();
  const biz = settings.invoices;
  if (!biz.businessName.trim() || !biz.address.trim()) return bad(409, 'Please fill in your business name and address in 1:1 Consultations → Settings → Invoices first.');
  const row: any = await OneToOneInvoice.findByPk(id);
  if (!row) return bad(404, 'Document not found.');
  if (row.status !== 'requested') return bad(409, 'This request was already decided.');

  const now = new Date();
  for (let attempt = 0; attempt < 5; attempt++) {
    const number = await nextNumber(row.kind, biz.prefix || 'RAH', now);
    try {
      const [won] = (await OneToOneInvoice.update(
        { status: 'issued', number, issuedAt: now, decidedAt: now, seller: { businessName: biz.businessName, gstNumber: biz.gstNumber, address: biz.address } } as any,
        { where: { id, status: 'requested' } }
      )) as [number];
      if (won !== 1) return bad(409, 'This request was just decided by someone else. Please refresh.');
      break;
    } catch (e) {
      if (attempt === 4) return bad(500, `Could not give the document a number: ${(e as Error).message}`);
    }
  }
  const fresh: any = await OneToOneInvoice.findByPk(id);
  const label = fresh.kind === 'invoice' ? 'invoice' : 'credit note';
  await notifyStudent(fresh.studentId, `🧾 Your ${label} is ready`, `${label[0].toUpperCase()}${label.slice(1)} ${fresh.number} for ${fmtRupees(fresh.totalPaise)} is ready. Open 1:1 Sessions to view or print it.`);
  await emailDocument(fresh).catch((e) => console.warn('[1:1 invoice] email failed:', (e as Error).message));
  return { ok: true, data: fresh };
}

export async function rejectInvoice(id: string, reason: string): Promise<InvoiceResult> {
  const why = clean(reason, 500);
  if (why.length < 3) return bad(400, 'Please write a reason. The student will see it.');
  const row: any = await OneToOneInvoice.findByPk(id);
  if (!row) return bad(404, 'Document not found.');
  if (row.status !== 'requested') return bad(409, 'This request was already decided.');
  const [won] = (await OneToOneInvoice.update({ status: 'rejected', reason: why, decidedAt: new Date() } as any, { where: { id, status: 'requested' } })) as [number];
  if (won !== 1) return bad(409, 'This request was just decided by someone else. Please refresh.');
  const fresh: any = await OneToOneInvoice.findByPk(id);
  if (fresh.kind === 'invoice') await notifyStudent(fresh.studentId, '🧾 Invoice not issued', `The invoice you asked for was not issued: ${why}. You can ask again with the right details.`);
  return { ok: true, data: fresh };
}

/* ---------------------------------------------------------------- credit notes follow refunds */

/**
 * After a refund is confirmed on a session that has an issued invoice, makes sure the refunded money is covered by
 * credit notes. A new refund adds to a credit note that is still waiting; otherwise it starts a new one.
 * Never throws: a problem here must not disturb the refund itself.
 */
export async function syncCreditNotes(sessionId: string, refundedPaise: number): Promise<void> {
  try {
    if (!(refundedPaise > 0)) return;
    const invoice: any = await OneToOneInvoice.findOne({ where: { sessionId, kind: 'invoice', status: 'issued' } });
    if (!invoice) return;
    const notes: any[] = await OneToOneInvoice.findAll({ where: { invoiceId: invoice.id, kind: 'credit_note' } });
    const covered = notes.filter((n) => n.status !== 'rejected').reduce((sum, n) => sum + n.totalPaise, 0);
    const delta = Math.min(refundedPaise, invoice.totalPaise) - covered;
    if (!(delta > 0)) return;

    const waiting = notes.find((n) => n.status === 'requested');
    if (waiting) {
      const total = waiting.totalPaise + delta;
      await waiting.update({ totalPaise: total, ...splitGst(total, waiting.gstRate), reason: `Refund of ${fmtRupees(total)}` });
      return;
    }
    await OneToOneInvoice.create({
      sessionId,
      studentId: invoice.studentId,
      kind: 'credit_note',
      status: 'requested',
      invoiceId: invoice.id,
      totalPaise: delta,
      ...splitGst(delta, invoice.gstRate),
      gstRate: invoice.gstRate,
      billingName: invoice.billingName,
      billingGstin: invoice.billingGstin,
      billingAddress: invoice.billingAddress,
      description: `Credit note against invoice ${invoice.number}`,
      reason: `Refund of ${fmtRupees(delta)}`,
      requestedAt: new Date(),
    } as any);
    await notifyAdmins('🧾 Credit note to approve', `${fmtRupees(delta)} was refunded on invoice ${invoice.number}. Approve the credit note in 1:1 Consultations → Invoices.`);
  } catch (e) {
    console.error('[1:1 invoice] could not prepare the credit note:', (e as Error).message);
  }
}

/* ---------------------------------------------------------------- lists */

export const presentDocument = (d: any, extra: Record<string, unknown> = {}) => {
  const o = d.toJSON ? d.toJSON() : { ...d };
  return {
    id: o.id,
    sessionId: o.sessionId,
    kind: o.kind,
    status: o.status,
    number: o.number || null,
    invoiceId: o.invoiceId || null,
    totalPaise: o.totalPaise,
    taxablePaise: o.taxablePaise,
    gstPaise: o.gstPaise,
    gstRate: o.gstRate,
    billingName: o.billingName,
    billingGstin: o.billingGstin || null,
    billingAddress: o.billingAddress || null,
    description: o.description,
    reason: o.reason || null,
    requestedAt: o.requestedAt,
    issuedAt: o.issuedAt || null,
    ...extra,
  };
};

export async function listForStudent(studentId: string) {
  const rows: any[] = await OneToOneInvoice.findAll({ where: { studentId }, order: [['createdAt', 'DESC']] });
  return rows.map((r) => presentDocument(r));
}

export async function listForAdmin(status?: string) {
  const where: any = {};
  if (status && ['requested', 'issued', 'rejected'].includes(status)) where.status = status;
  const rows: any[] = await OneToOneInvoice.findAll({ where, order: [['createdAt', 'DESC']] });
  const sessionIds = [...new Set(rows.map((r) => r.sessionId))];
  const sessions: any[] = sessionIds.length
    ? await OneToOneSession.findAll({ where: { id: { [Op.in]: sessionIds } }, include: [{ model: User, as: 'student', attributes: ['id', 'name', 'email'] }] } as any)
    : [];
  return rows.map((r) => {
    const s = sessions.find((x) => x.id === r.sessionId);
    return presentDocument(r, { topic: s?.topic || '', student: s?.student ? { id: s.student.id, name: s.student.name, email: s.student.email } : null, scheduledAt: s?.scheduledAt || null });
  });
}

/* ---------------------------------------------------------------- the printable document */

const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const nl = (v: unknown) => esc(v).replace(/\n/g, '<br>');

/** A self-contained HTML page (inline styles only), good for printing to PDF and for email. */
export async function renderDocument(id: string, opts: { forEmail?: boolean } = {}): Promise<string | null> {
  const d: any = await OneToOneInvoice.findByPk(id);
  if (!d || d.status !== 'issued') return null;
  const isCredit = d.kind === 'credit_note';
  const seller = d.seller || { businessName: '', gstNumber: '', address: '' };
  let againstNumber = '';
  if (isCredit && d.invoiceId) {
    const inv: any = await OneToOneInvoice.findByPk(d.invoiceId);
    againstNumber = inv?.number || '';
  }
  const date = new Date(d.issuedAt || d.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric' });
  const title = isCredit ? 'CREDIT NOTE' : d.gstRate > 0 && seller.gstNumber ? 'TAX INVOICE' : 'INVOICE';
  const money = (p: number) => esc(fmtRupees(p));
  const sign = isCredit ? '-' : '';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} ${esc(d.number)}</title>
<style>@media print{.noprint{display:none!important}body{background:#fff!important}}</style></head>
<body style="margin:0;background:#f5f2ec;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<div style="max-width:720px;margin:0 auto;padding:16px">
${opts.forEmail ? '' : '<p class="noprint" style="text-align:right;margin:0 0 10px"><button onclick="window.print()" style="background:#c4431d;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-weight:bold;cursor:pointer">Print or save as PDF</button></p>'}
<div style="background:#fff;border:1px solid #e7e5e4;border-radius:14px;padding:28px">
<table role="presentation" width="100%" style="border-collapse:collapse"><tr>
<td style="vertical-align:top"><div style="font-size:20px;font-weight:bold">${esc(seller.businessName)}</div>
<div style="font-size:12px;color:#57534e;margin-top:4px">${nl(seller.address)}</div>
${seller.gstNumber ? `<div style="font-size:12px;color:#57534e;margin-top:4px">GSTIN: <strong>${esc(seller.gstNumber)}</strong></div>` : ''}</td>
<td style="vertical-align:top;text-align:right"><div style="font-size:22px;font-weight:bold;color:#c4431d">${esc(title)}</div>
<div style="font-size:13px;margin-top:6px">No: <strong>${esc(d.number)}</strong></div>
<div style="font-size:13px">Date: ${esc(date)}</div>
${againstNumber ? `<div style="font-size:13px">Against invoice: <strong>${esc(againstNumber)}</strong></div>` : ''}</td></tr></table>
<hr style="border:0;border-top:1px solid #e7e5e4;margin:18px 0">
<div style="font-size:11px;color:#78716c;text-transform:uppercase;letter-spacing:.05em">Billed to</div>
<div style="font-size:15px;font-weight:bold;margin-top:2px">${esc(d.billingName)}</div>
${d.billingAddress ? `<div style="font-size:12px;color:#57534e">${nl(d.billingAddress)}</div>` : ''}
${d.billingGstin ? `<div style="font-size:12px;color:#57534e">GSTIN: <strong>${esc(d.billingGstin)}</strong></div>` : ''}
<table role="presentation" width="100%" style="border-collapse:collapse;margin-top:20px;font-size:13px">
<tr style="background:#f5f5f4"><th align="left" style="padding:9px 10px">Description</th><th align="right" style="padding:9px 10px">Amount</th></tr>
<tr><td style="padding:10px;border-bottom:1px solid #e7e5e4">${esc(d.description)}${isCredit && d.reason ? `<div style="color:#78716c;font-size:12px">${esc(d.reason)}</div>` : ''}</td><td align="right" style="padding:10px;border-bottom:1px solid #e7e5e4">${sign}${money(d.taxablePaise)}</td></tr>
${d.gstRate > 0 ? `<tr><td style="padding:10px;border-bottom:1px solid #e7e5e4">GST @ ${esc(d.gstRate)}%</td><td align="right" style="padding:10px;border-bottom:1px solid #e7e5e4">${sign}${money(d.gstPaise)}</td></tr>` : ''}
<tr><td style="padding:12px 10px;font-weight:bold;font-size:15px">${isCredit ? 'Total credited' : 'Total paid'}</td><td align="right" style="padding:12px 10px;font-weight:bold;font-size:15px">${sign}${money(d.totalPaise)}</td></tr></table>
<p style="font-size:11px;color:#78716c;margin:18px 0 0">${isCredit ? 'This credit note reduces the invoice named above. The amount is returned to the original payment method.' : 'Paid online. This is a computer generated document and needs no signature.'}${d.gstRate > 0 ? ' The amount includes GST.' : ''}</p>
</div></div></body></html>`;
}

async function emailDocument(d: any): Promise<void> {
  const student: any = await User.findByPk(d.studentId);
  if (!student?.email) return;
  const html = await renderDocument(d.id, { forEmail: true });
  if (!html) return;
  await sendMail({ to: student.email, subject: `${d.kind === 'invoice' ? 'Invoice' : 'Credit note'} ${d.number}`, html });
}
