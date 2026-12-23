import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import {
  requestSession,
  getMySessions,
  respondToReschedule,
  cancelMySession,
  getCancelPreview,
  getAllSessions,
  acceptSession,
  rejectSession,
  rescheduleSession,
  createClassForSession,
  completeSession,
  markRefundSent,
  retryRefund,
  logJoin,
  logStart,
  resolveSession,
  reportClassProblem,
} from '../controllers/oneToOne.controller';
import { getBookingInfo, listSlots, bookSlot, getPaymentOrder, verifyPayment, getMoveOptions, moveMyBooking } from '../controllers/oneToOneBooking.controller';
import { myDocuments, askForInvoice, showDocument, adminDocuments, approveDocument, rejectDocument, report, exportReport } from '../controllers/oneToOneDocs.controller';
import {
  getAdminSettings,
  saveAdminSettings,
  adminBulkCreateSlots,
  adminClearSlots,
  adminListSlots,
  adminAddSlot,
  adminUpdateSlot,
  adminDeleteSlot,
} from '../controllers/oneToOneAdmin.controller';

const router = Router();

router.use(authenticate);

// Student: slot booking
router.get('/booking-info', getBookingInfo);
router.get('/slots', listSlots);
router.post('/book', bookSlot);
router.get('/:id/payment-order', getPaymentOrder);
router.post('/:id/verify-payment', verifyPayment);
router.get('/:id/move-options', getMoveOptions);
router.post('/:id/move', moveMyBooking);
router.get('/:id/cancel-preview', getCancelPreview);

// Student (and admin): invoices and credit notes
router.get('/invoices/mine', myDocuments);
router.get('/invoices/:id/document', showDocument);
router.post('/:id/invoice-request', askForInvoice);

// Student: ask for a time of their own (answered by the admin)
router.post('/', requestSession);
router.get('/mine', getMySessions);
router.post('/:id/respond', respondToReschedule);
router.post('/:id/cancel', cancelMySession);
router.post('/:id/join-click', logJoin);
router.post('/:id/report', reportClassProblem);

// Admin (declared with requireAdmin per route so the student routes above stay open to students)
router.get('/admin/all', requireAdmin, getAllSessions);
router.get('/admin/invoices', requireAdmin, adminDocuments);
router.post('/admin/invoices/:id/approve', requireAdmin, approveDocument);
router.post('/admin/invoices/:id/reject', requireAdmin, rejectDocument);
router.get('/admin/reports', requireAdmin, report);
router.get('/admin/reports/export', requireAdmin, exportReport);
router.get('/admin/settings', requireAdmin, getAdminSettings);
router.put('/admin/settings', requireAdmin, saveAdminSettings);
router.get('/admin/slots', requireAdmin, adminListSlots);
router.post('/admin/slots', requireAdmin, adminAddSlot);
router.post('/admin/slots/bulk', requireAdmin, adminBulkCreateSlots);
router.post('/admin/slots/clear', requireAdmin, adminClearSlots);
router.patch('/admin/slots/:id', requireAdmin, adminUpdateSlot);
router.delete('/admin/slots/:id', requireAdmin, adminDeleteSlot);
router.post('/:id/accept', requireAdmin, acceptSession);
router.post('/:id/reject', requireAdmin, rejectSession);
router.post('/:id/reschedule', requireAdmin, rescheduleSession);
router.post('/:id/create-class', requireAdmin, createClassForSession);
router.post('/:id/complete', requireAdmin, completeSession);
router.post('/:id/refund-sent', requireAdmin, markRefundSent);
router.post('/:id/refund-retry', requireAdmin, retryRefund);
router.post('/:id/host-start', requireAdmin, logStart);
router.post('/:id/resolve', requireAdmin, resolveSession);

export default router;
