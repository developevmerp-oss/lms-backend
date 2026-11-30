import { Request, Response } from 'express';
import { processConsentEvent } from '../services/whatsAppConsent.service';

/**
 * Public & Student WhatsApp Consent Controller
 */

export async function publicWebOptIn(req: Request, res: Response): Promise<void> {
  const { phoneNumber, otpVerificationId, otpVerified } = req.body;

  if (!phoneNumber || !otpVerificationId || otpVerified !== true) {
    res.status(400).json({
      error: 'INVALID_OPT_IN_PAYLOAD: Valid phoneNumber, otpVerificationId, and verified OTP are required',
    });
    return;
  }

  try {
    const result = await processConsentEvent({
      rawPhone: phoneNumber,
      eventType: 'WEB_OPT_IN',
      actor: { type: 'USER' },
      webSubmissionTimestamp: new Date(),
      otpEvidence: { verified: true, verificationId: otpVerificationId },
    });

    res.status(200).json({
      success: true,
      message: 'Opt-in registered successfully',
      result,
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
}
