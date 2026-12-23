import { Request, Response } from 'express';
import { handleRazorpayWebhook } from '../services/oneToOnePayments.service';

/**
 * Razorpay calls this URL when a payment is captured, even if the student closed the page right after paying.
 * Set it up in Razorpay Dashboard -> Settings -> Webhooks:
 *   URL     https://<your backend>/api/payments/webhook/razorpay
 *   Events  payment.captured, order.paid, refund.processed, refund.failed
 *   Secret  the same value as the RAZORPAY_WEBHOOK_SECRET environment variable
 * The request body is signed; the signature is checked against the raw body captured in index.ts.
 */
export const razorpayWebhook = async (req: Request, res: Response): Promise<any> => {
  try {
    const result = await handleRazorpayWebhook((req as any).rawBody, req.headers['x-razorpay-signature'] as string | undefined);
    return res.status(result.status).json(result.body);
  } catch (error: any) {
    console.error('[razorpay webhook] failed:', error);
    // 500 makes Razorpay retry later, which is what we want for a temporary problem
    return res.status(500).json({ success: false });
  }
};
