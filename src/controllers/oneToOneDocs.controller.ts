import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import OneToOneInvoice from '../models/oneToOneInvoice';
import { getSettings } from '../services/oneToOneSettings.service';
import { requestInvoice, approveInvoice, rejectInvoice, listForStudent, listForAdmin, presentDocument, renderDocument } from '../services/oneToOneInvoices.service';
import { parseRange, buildReport, buildCsv } from '../services/oneToOneReports.service';

/** Invoices, credit notes and reports for 1:1 sessions. */

const fail = (res: Response, status: number, message: string) => res.status(status).json({ success: false, message });

/* ============================================================== STUDENT */

export const myDocuments = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const settings = await getSettings();
    return res.status(200).json({ success: true, data: { enabled: settings.invoices.enabled, documents: await listForStudent(req.user!.id) } });
  } catch (e: any) {
    return fail(res, 500, e.message);
  }
};

export const askForInvoice = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const r = await requestInvoice(String(req.params.id), req.user!.id, {
      billingName: req.body?.billingName,
      gstin: req.body?.gstin,
      address: req.body?.address,
    });
    if (!r.ok) return fail(res, r.status, r.message);
    return res.status(201).json({ success: true, message: 'Invoice requested. The admin will approve it soon and you will be notified.', data: presentDocument(r.data) });
  } catch (e: any) {
    return fail(res, 500, e.message);
  }
};

/** The printable page. A student can open only their own documents; the admin any. */
export const showDocument = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const doc: any = await OneToOneInvoice.findByPk(String(req.params.id));
    if (!doc || (req.user!.role !== 'admin' && doc.studentId !== req.user!.id)) return fail(res, 404, 'Document not found.');
    const html = await renderDocument(doc.id);
    if (!html) return fail(res, 409, 'This document has not been issued yet.');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send(html);
  } catch (e: any) {
    return fail(res, 500, e.message);
  }
};

/* ============================================================== ADMIN */

export const adminDocuments = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    return res.status(200).json({ success: true, data: await listForAdmin(typeof req.query.status === 'string' ? req.query.status : undefined) });
  } catch (e: any) {
    return fail(res, 500, e.message);
  }
};

export const approveDocument = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const r = await approveInvoice(String(req.params.id));
    if (!r.ok) return fail(res, r.status, r.message);
    return res.status(200).json({ success: true, message: `Issued as ${r.data.number}.`, data: presentDocument(r.data) });
  } catch (e: any) {
    return fail(res, 500, e.message);
  }
};

export const rejectDocument = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const r = await rejectInvoice(String(req.params.id), String(req.body?.reason || ''));
    if (!r.ok) return fail(res, r.status, r.message);
    return res.status(200).json({ success: true, message: 'Request rejected.', data: presentDocument(r.data) });
  } catch (e: any) {
    return fail(res, 500, e.message);
  }
};

export const report = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const range = parseRange(req.query.from, req.query.to);
    return res.status(200).json({ success: true, data: await buildReport(range) });
  } catch (e: any) {
    return fail(res, /date|period|real/i.test(e.message) ? 400 : 500, e.message);
  }
};

export const exportReport = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const range = parseRange(req.query.from, req.query.to);
    const csv = await buildCsv(range);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="one-to-one-${range.from}-to-${range.to}.csv"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).send('\uFEFF' + csv);
  } catch (e: any) {
    return fail(res, /date|period|real/i.test(e.message) ? 400 : 500, e.message);
  }
};
