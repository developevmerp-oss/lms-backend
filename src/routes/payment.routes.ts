import { Router } from 'express';
import {
  getRazorpayKey,
  createPaymentOrder,
  verifyPayment,
  updateRazorpayConfig,
  recordPaymentFailure,
  getPaymentHistory,
  deletePaymentTransaction,
  getMyInstallmentPlans,
  getAllStudentInstallmentPlans,
  checkAndSendInstallmentReminders,
  sendManualInstallmentReminder,
} from '../controllers/payment.controller';
import { razorpayWebhook } from '../controllers/razorpayWebhook.controller';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';

const router = Router();

// Public / Student payment endpoints
router.get('/key', getRazorpayKey);
router.post('/create-order', createPaymentOrder);
router.post('/record-failure', recordPaymentFailure);
router.post('/verify', verifyPayment);
router.get('/my-installments', authenticate, getMyInstallmentPlans);
// Razorpay -> us (signed with RAZORPAY_WEBHOOK_SECRET, no login)
router.post('/webhook/razorpay', razorpayWebhook);

// Admin-only management & history endpoints
router.post('/config', authenticate, requireAdmin, updateRazorpayConfig);
router.get('/history', authenticate, requireAdmin, getPaymentHistory);
router.delete('/transaction/:id', authenticate, requireAdmin, deletePaymentTransaction);
router.get('/installments', authenticate, requireAdmin, getAllStudentInstallmentPlans);
router.post('/installments/:planId/remind', authenticate, requireAdmin, sendManualInstallmentReminder);
router.post('/installments/check-reminders', authenticate, requireAdmin, checkAndSendInstallmentReminders);

export default router;

