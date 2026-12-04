import { Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { Op } from 'sequelize';
import db from '../models';
import { sendWhatsAppNotification } from '../services/whatsAppOutbound.service';
import { resolveConfiguredWhatsAppTemplate } from '../services/whatsAppChat.service';
import { dispatchWorkflowEvent } from '../services/workflowEngine.service';
import { encryptSecret, decryptSecret, maskSecret } from '../utils/crypto.util';
import { sendStudentWelcomeEmail, siteUrl } from '../services/welcomeEmail';

const { User, SalesRecord, Notification, CommunityWin, LevelTier, PaymentTransaction, Course, UserCourse, StudentInstallmentPlan } = db;

// Helper to compute next installment due date based on frequency
export const computeNextDueDate = (frequency: string, fromDate = new Date()): Date => {
  const d = new Date(fromDate);
  const freqLower = (frequency || 'monthly').toLowerCase().trim();
  switch (freqLower) {
    case 'weekly':
      d.setDate(d.getDate() + 7);
      break;
    case 'biweekly':
      d.setDate(d.getDate() + 14);
      break;
    case 'monthly':
      d.setMonth(d.getMonth() + 1);
      break;
    case '2months':
      d.setMonth(d.getMonth() + 2);
      break;
    case '3months':
    case 'quarterly':
      d.setMonth(d.getMonth() + 3);
      break;
    case '6months':
    case 'halfyearly':
      d.setMonth(d.getMonth() + 6);
      break;
    default: {
      const daysMatch = freqLower.match(/(\d+)\s*days?/);
      if (daysMatch) {
        d.setDate(d.getDate() + parseInt(daysMatch[1], 10));
      } else {
        const monthsMatch = freqLower.match(/(\d+)\s*months?/);
        if (monthsMatch) {
          d.setMonth(d.getMonth() + parseInt(monthsMatch[1], 10));
        } else {
          d.setMonth(d.getMonth() + 1);
        }
      }
      break;
    }
  }
  return d;
};

export interface RazorpayKeyResolution {
  keyId: string;
  keySecret: string;
  isConfigured: boolean;
  isProductionLive: boolean;
  source: 'env' | 'database' | 'development_fallback' | 'none';
  error?: string;
}

const JWT_SECRET = process.env.JWT_SECRET || 'your_secret_key';

// Helper to resolve active Razorpay keys with DB persistence fallback & strict production fail-safe
export const resolveRazorpayKeys = async (): Promise<RazorpayKeyResolution> => {
  const isProduction = process.env.NODE_ENV === 'production';

  // 1. Check environment variables
  const envKeyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const envKeySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();

  // 2. Check persistent SystemSettings table in Postgres
  let dbKeyId = '';
  let dbKeySecret = '';
  try {
    const [rows]: any = await db.sequelize.query(
      `SELECT "key", "value" FROM "SystemSettings" WHERE "key" IN ('RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET');`
    );
    if (rows && rows.length > 0) {
      const rawId = rows.find((r: any) => r.key === 'RAZORPAY_KEY_ID')?.value;
      const rawSecret = rows.find((r: any) => r.key === 'RAZORPAY_KEY_SECRET')?.value;
      if (rawId) dbKeyId = String(rawId).trim();
      if (rawSecret) {
        try {
          dbKeySecret = decryptSecret(String(rawSecret).trim());
        } catch (decErr: any) {
          console.error('[PaymentSecurity] Failed to decrypt RAZORPAY_KEY_SECRET from SystemSettings');
          dbKeySecret = '';
        }
      }
    }
  } catch (dbErr: any) {
    console.warn('[PaymentSecurity] SystemSettings key lookup warning:', dbErr?.message);
  }

  // Active candidate: Environment variables take precedence if non-dummy, else database
  let candidateKeyId = '';
  let candidateKeySecret = '';
  let source: 'env' | 'database' | 'development_fallback' | 'none' = 'none';

  if (envKeyId && envKeySecret && !envKeyId.includes('1DP5mmOlF5G5ag')) {
    candidateKeyId = envKeyId;
    candidateKeySecret = envKeySecret;
    source = 'env';
  } else if (dbKeyId && dbKeySecret && !dbKeyId.includes('1DP5mmOlF5G5ag')) {
    candidateKeyId = dbKeyId;
    candidateKeySecret = dbKeySecret;
    source = 'database';
  }

  // ── PRODUCTION FAIL-SAFE ENFORCEMENT ──
  if (isProduction) {
    // Both Key ID and Key Secret MUST be present
    if (!candidateKeyId || !candidateKeySecret) {
      return {
        keyId: '',
        keySecret: '',
        isConfigured: false,
        isProductionLive: false,
        source: 'none',
        error: 'LIVE_PAYMENT_GATEWAY_NOT_CONFIGURED',
      };
    }

    // Must NOT start with rzp_test_ or contain test dummy IDs
    if (candidateKeyId.startsWith('rzp_test_') || candidateKeyId.includes('1DP5mmOlF5G5ag')) {
      console.error('[PaymentSecurity CRITICAL] Attempted to use test Razorpay key in production environment!');
      return {
        keyId: '',
        keySecret: '',
        isConfigured: false,
        isProductionLive: false,
        source: 'none',
        error: 'TEST_CREDENTIALS_REJECTED_IN_PRODUCTION',
      };
    }

    // Valid production live credentials
    return {
      keyId: candidateKeyId,
      keySecret: candidateKeySecret,
      isConfigured: true,
      isProductionLive: true,
      source,
    };
  }

  // ── DEVELOPMENT / TEST MODE (NODE_ENV !== 'production') ──
  if (candidateKeyId && candidateKeySecret) {
    return {
      keyId: candidateKeyId,
      keySecret: candidateKeySecret,
      isConfigured: true,
      isProductionLive: candidateKeyId.startsWith('rzp_live_'),
      source,
    };
  }

  // Safe developer fallback (ONLY in non-production environments)
  const devKeyId = envKeyId || dbKeyId || 'rzp_test_1DP5mmOlF5G5ag';
  const devKeySecret = envKeySecret || dbKeySecret || '';
  return {
    keyId: devKeyId,
    keySecret: devKeySecret,
    isConfigured: !!(devKeyId && devKeySecret && !devKeyId.includes('1DP5mmOlF5G5ag')),
    isProductionLive: false,
    source: 'development_fallback',
  };
};

// ── GET PUBLIC RAZORPAY KEY & STATUS ──
export const getRazorpayKey = async (_req: Request, res: Response): Promise<any> => {
  try {
    const keys = await resolveRazorpayKeys();
    const isProduction = process.env.NODE_ENV === 'production';

    if (isProduction && !keys.isConfigured) {
      return res.status(503).json({
        success: false,
        code: keys.error || 'LIVE_PAYMENT_GATEWAY_NOT_CONFIGURED',
        message: 'Live payment gateway is currently unavailable. Please contact academy support.',
        isConfigured: false,
      });
    }

    return res.status(200).json({
      success: true,
      keyId: keys.keyId,
      isConfigured: keys.isConfigured,
      environment: isProduction ? 'live' : 'test',
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      code: 'PAYMENT_CONFIGURATION_ERROR',
      message: 'Failed to retrieve payment configuration.',
    });
  }
};

// ── UPDATE RAZORPAY KEYS (ADMIN) ──
export const updateRazorpayConfig = async (req: Request, res: Response): Promise<any> => {
  try {
    const { keyId, keySecret } = req.body;
    const isProduction = process.env.NODE_ENV === 'production';

    if (!keyId || !keySecret) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_PAYMENT_CREDENTIALS',
        message: 'Both keyId and keySecret are required.',
      });
    }

    const cleanKeyId = String(keyId).trim();
    const cleanKeySecret = String(keySecret).trim();

    // In production, reject test keys
    if (isProduction && (cleanKeyId.startsWith('rzp_test_') || cleanKeyId.includes('1DP5mmOlF5G5ag'))) {
      return res.status(400).json({
        success: false,
        code: 'TEST_CREDENTIALS_REJECTED_IN_PRODUCTION',
        message: 'Cannot configure test keys (rzp_test_*) in production mode. Live keys (rzp_live_*) are required.',
      });
    }

    // Encrypt the secret using AES-256-GCM before saving to PostgreSQL
    let encryptedSecret: string;
    try {
      encryptedSecret = encryptSecret(cleanKeySecret);
    } catch (encErr: any) {
      console.error('[PaymentSecurity] Secret encryption failed during config update:', encErr?.message);
      return res.status(500).json({
        success: false,
        code: 'SECRET_ENCRYPTION_FAILED',
        message: 'Failed to encrypt secret. Ensure ENCRYPTION_KEY is properly configured.',
      });
    }

    // Persist to database so Render restarts never lose the keys
    try {
      await db.sequelize.query(
        `INSERT INTO "SystemSettings" ("key", "value", "createdAt", "updatedAt")
         VALUES ('RAZORPAY_KEY_ID', :val, NOW(), NOW())
         ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW();`,
        { replacements: { val: cleanKeyId } }
      );

      await db.sequelize.query(
        `INSERT INTO "SystemSettings" ("key", "value", "createdAt", "updatedAt")
         VALUES ('RAZORPAY_KEY_SECRET', :val, NOW(), NOW())
         ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW();`,
        { replacements: { val: encryptedSecret } }
      );
    } catch (dbErr: any) {
      console.warn('Could not persist keys to SystemSettings table:', dbErr?.message);
      return res.status(500).json({
        success: false,
        code: 'DATABASE_PERSISTENCE_FAILED',
        message: 'Could not persist keys to database.',
      });
    }

    // Return clean keyId and maskedKeyId, NEVER return keySecret
    return res.status(200).json({
      success: true,
      message: 'Razorpay keys updated and securely encrypted in database!',
      keyId: cleanKeyId,
      maskedKeyId: maskSecret(cleanKeyId),
      isConfigured: true,
      environment: isProduction ? 'live' : 'test',
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      code: 'CONFIG_UPDATE_FAILED',
      message: 'Failed to update keys',
      error: error?.message,
    });
  }
};

// ── CREATE RAZORPAY ORDER & LOG TRANSACTION AS PENDING ──
export const createPaymentOrder = async (req: Request, res: Response): Promise<any> => {
  try {
    const {
      amount,
      currency = 'INR',
      tierCode = 'L0',
      tierName = 'Fast Track',
      courseId,
      customerEmail,
      customerPhone,
      customerName,
      isInstallment,
      existingPlanId,
    } = req.body;

    // ── INPUT VALIDATION (M-02) ──
    if (amount === undefined || amount === null || String(amount).trim() === '') {
      return res.status(400).json({ success: false, code: 'AMOUNT_REQUIRED', message: 'Payment amount is required' });
    }

    const cleanAmount = Number(amount);
    if (!Number.isFinite(cleanAmount) || isNaN(cleanAmount) || cleanAmount <= 0) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_AMOUNT',
        message: 'Payment amount must be a positive finite number greater than zero.',
      });
    }

    // Validate decimal precision: strictly at most 2 decimal places for fiat/INR subunits
    const amountStr = String(amount).trim();
    const decimalParts = amountStr.split('.');
    if (decimalParts.length > 1 && decimalParts[1].length > 2) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_AMOUNT_PRECISION',
        message: 'Payment amount cannot have more than 2 decimal places.',
      });
    }

    // Currency format validation (ISO 4217 3-letter)
    const cleanCurrency = String(currency || 'INR').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cleanCurrency)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_CURRENCY',
        message: 'Invalid currency code format.',
      });
    }

    let resolvedTierCode = tierCode;
    let resolvedTierName = tierName;

    // ── AUTHORITATIVE PRICING VALIDATION (M-02) ──
    if (courseId) {
      let c: any = null;
      try {
        c = await Course.findByPk(courseId);
      } catch (_) { }

      if (!c) {
        return res.status(404).json({ success: false, code: 'COURSE_NOT_FOUND', message: 'Requested course was not found.' });
      }

      resolvedTierCode = 'COURSE';
      resolvedTierName = c.title;

      // Standalone course enrollment window validation
      const isStandalone = !c.levelCode || c.levelCode === 'NONE' || String(c.levelCode).trim() === '';
      if (isStandalone && !c.validityMonths) {
        const now = new Date();
        if (c.validityStartDate && new Date(c.validityStartDate) > now) {
          const startStr = new Date(c.validityStartDate).toLocaleDateString('en-IN', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          });
          return res.status(400).json({
            message: `Enrollment for "${c.title}" will open on ${startStr}. Please check back then.`,
          });
        }
        if (c.validityEndDate && new Date(c.validityEndDate) < now) {
          const endStr = new Date(c.validityEndDate).toLocaleDateString('en-IN', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          });
          return res.status(400).json({
            message: `Enrollment for "${c.title}" closed on ${endStr}. Course validity has expired.`,
          });
        }
      }

      // Authoritative Price Verification
      if (c.price) {
        const rawBase = parseFloat(String(c.price).replace(/[^0-9.]/g, ''));
        if (rawBase > 0) {
          let expectedPrice = rawBase;
          const now = new Date();
          if (c.offerActive) {
            const startOk = !c.offerStartDate || new Date(c.offerStartDate) <= now;
            const endOk = !c.offerEndDate || new Date(c.offerEndDate) >= now;
            if (startOk && endOk && c.discountValue && c.discountValue > 0) {
              if (c.discountType === 'percentage') {
                expectedPrice = Math.max(1, rawBase * (1 - c.discountValue / 100));
              } else {
                expectedPrice = Math.max(1, rawBase - c.discountValue);
              }
            }
          }
          if (Math.abs(cleanAmount - expectedPrice) > 1) {
            return res.status(400).json({
              success: false,
              code: 'PRICE_TAMPERING_DETECTED',
              message: `Submitted amount ₹${cleanAmount} does not match authoritative course price ₹${expectedPrice}.`,
            });
          }
        }
      }
    } else if (isInstallment && existingPlanId) {
      try {
        const plan = await StudentInstallmentPlan.findByPk(existingPlanId);
        if (plan && plan.installmentAmount) {
          if (Math.abs(cleanAmount - Number(plan.installmentAmount)) > 1) {
            return res.status(400).json({
              success: false,
              code: 'PRICE_TAMPERING_DETECTED',
              message: `Submitted amount does not match scheduled installment amount of ₹${plan.installmentAmount}.`,
            });
          }
        }
      } catch (_) { }
    } else if (tierCode && tierCode !== 'COURSE') {
      try {
        const matchedTier = await LevelTier.findOne({ where: { code: tierCode.trim().toUpperCase() } });
        if (matchedTier && matchedTier.price) {
          const rawTierBase = parseFloat(String(matchedTier.price).replace(/[^0-9.]/g, ''));
          if (rawTierBase > 0 && !isInstallment) {
            let expectedTierPrice = rawTierBase;
            const now = new Date();
            if (matchedTier.offerActive) {
              const startOk = !matchedTier.offerStartDate || new Date(matchedTier.offerStartDate) <= now;
              const endOk = !matchedTier.offerEndDate || new Date(matchedTier.offerEndDate) >= now;
              if (startOk && endOk && matchedTier.discountValue && matchedTier.discountValue > 0) {
                if (matchedTier.discountType === 'percentage') {
                  expectedTierPrice = Math.max(1, rawTierBase * (1 - matchedTier.discountValue / 100));
                } else {
                  expectedTierPrice = Math.max(1, rawTierBase - matchedTier.discountValue);
                }
              }
            }
            if (Math.abs(cleanAmount - expectedTierPrice) > 1) {
              return res.status(400).json({
                success: false,
                code: 'PRICE_TAMPERING_DETECTED',
                message: `Submitted amount ₹${cleanAmount} does not match authoritative tier price ₹${expectedTierPrice}.`,
              });
            }
          }
        }
      } catch (_) { }
    }

    const amountInPaise = Math.round(cleanAmount * 100);
    let orderId = `order_${resolvedTierCode.toLowerCase()}_${Date.now()}`;

    const keys = await resolveRazorpayKeys();
    const isProduction = process.env.NODE_ENV === 'production';

    // In production, live credentials are MANDATORY. Never create unbacked orders!
    if (isProduction && !keys.isConfigured) {
      return res.status(503).json({
        success: false,
        code: keys.error || 'LIVE_PAYMENT_GATEWAY_NOT_CONFIGURED',
        message: 'Live payment gateway is currently unavailable. Please contact academy support.',
      });
    }

    const { keyId, keySecret } = keys;

    // If live/test Razorpay credentials exist, create order via Razorpay API
    if (keyId && keySecret && !keyId.includes('1DP5mmOlF5G5ag')) {
      try {
        const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
        const response = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${authHeader}`,
          },
          body: JSON.stringify({
            amount: amountInPaise,
            currency: cleanCurrency,
            receipt: `rcpt_${resolvedTierCode.toLowerCase()}_${Date.now()}`,
            notes: {
              tierCode: resolvedTierCode,
              tierName: resolvedTierName,
              courseId: courseId || '',
              customerEmail: customerEmail || '',
              customerName: customerName || '',
            },
          }),
        });

        const orderData = await response.json();
        if (response.ok && orderData.id) {
          orderId = orderData.id;
        } else if (isProduction) {
          console.error('[Razorpay Order API Error in Production]:', orderData);
          return res.status(502).json({
            success: false,
            code: 'PAYMENT_GATEWAY_COMMUNICATION_ERROR',
            message: 'Failed to initiate order with Razorpay gateway. Please try again.',
          });
        }
      } catch (rErr: any) {
        console.warn('Razorpay API order creation warning, using direct order tracking:', rErr?.message);
        if (isProduction) {
          return res.status(502).json({
            success: false,
            code: 'PAYMENT_GATEWAY_UNREACHABLE',
            message: 'Payment gateway communication failure. Please check your connection and try again.',
          });
        }
      }
    }

    // Try finding existing student by email
    let matchedUserId: string | null = null;
    if (customerEmail) {
      const existingUser = await User.findOne({ where: { email: customerEmail.trim().toLowerCase() } });
      if (existingUser) matchedUserId = existingUser.id;
    }

    // Record initial transaction in database as 'pending'
    try {
      await PaymentTransaction.create({
        orderId,
        tierCode: resolvedTierCode,
        tierName: resolvedTierName,
        courseId: courseId || null,
        amount: cleanAmount,
        currency: cleanCurrency,
        customerName: customerName || 'Art Student',
        customerEmail: (customerEmail || '').trim().toLowerCase(),
        customerPhone: customerPhone || '',
        userId: matchedUserId,
        status: 'pending',
      });
    } catch (dbErr: any) {
      console.warn('Could not insert initial pending payment transaction:', dbErr?.message);
    }

    return res.status(200).json({
      success: true,
      orderId,
      amount: amountInPaise,
      currency: cleanCurrency,
      keyId,
      tierCode: resolvedTierCode,
      tierName: resolvedTierName,
    });
  } catch (error: any) {
    console.error('Error creating payment order:', error);
    return res.status(500).json({ message: 'Failed to create payment order', error: error?.message });
  }
};

// ── RECORD PAYMENT FAILURE OR USER CANCELLATION ──
export const recordPaymentFailure = async (req: Request, res: Response): Promise<any> => {
  try {
    const { orderId, paymentId, reason, status = 'failed' } = req.body;

    if (!orderId) {
      return res.status(400).json({ message: 'orderId is required' });
    }

    const tx = await PaymentTransaction.findOne({ where: { orderId } });
    if (tx) {
      // Monotonic guard: never allow delayed failure callbacks to downgrade a completed payment
      if (tx.status === 'completed') {
        return res.status(200).json({ success: true, message: 'Transaction is already completed; failure event ignored.' });
      }

      // Distinguish client modal dismissal (retaining 'pending' outcome) from confirmed failure or explicit cancellation
      let targetStatus: 'pending' | 'failed' | 'cancelled' = 'failed';
      const reasonLower = String(reason || '').toLowerCase();
      const isDismissal = status === 'pending' || status === 'dismissed' || reasonLower.includes('closed') || reasonLower.includes('dismiss');

      if (isDismissal) {
        targetStatus = 'pending';
      } else if (status === 'cancelled') {
        targetStatus = 'cancelled';
      } else {
        targetStatus = 'failed';
      }

      await tx.update({
        status: targetStatus,
        paymentId: paymentId || tx.paymentId,
        failureReason: reason || (targetStatus === 'pending' ? 'Checkout window closed; payment outcome pending' : targetStatus === 'cancelled' ? 'User cancelled checkout' : 'Payment was declined or failed'),
      });
    }

    return res.status(200).json({ success: true, message: 'Transaction failure logged.' });
  } catch (error: any) {
    console.error('Error logging payment failure:', error);
    return res.status(500).json({ message: 'Failed to log payment failure', error: error?.message });
  }
};

// ── STRICT VERIFY RAZORPAY PAYMENT & UNLOCK MEMBERSHIP ──
export const verifyPayment = async (req: Request, res: Response): Promise<any> => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      tierCode = 'L0',
      tierName = 'Fast Track',
      courseId,
      amount = 499,
      email,
      name,
      phone,
      password,
      paymentMethod = 'Online / Razorpay',
      // Installment parameters
      isInstallment,
      planId,
      planName,
      planFrequency,
      installmentAmount,
      totalInstallments,
      existingPlanId,
    } = req.body;

    if (!razorpay_payment_id || !razorpay_order_id) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PAYMENT_PARAMETERS',
        message: 'Invalid payment parameters. Payment could not be verified.',
      });
    }

    // ── PHASE A: EXTERNAL VALIDATION & INTEGRITY CHECKS (WITHOUT DB LOCKS) ──

    // 1. Resolve original server-created transaction
    const tx = await PaymentTransaction.findOne({ where: { orderId: razorpay_order_id } });

    if (!tx) {
      return res.status(404).json({
        success: false,
        code: 'PAYMENT_TRANSACTION_NOT_FOUND',
        message: 'Original payment transaction was not found for this order.',
      });
    }

    // Idempotency fast check
    if (tx.status === 'completed') {
      return res.status(200).json({
        success: true,
        alreadyCompleted: true,
        message: 'Payment has already been verified and course access granted.',
        data: {
          orderId: tx.orderId,
          paymentId: tx.paymentId,
          status: tx.status,
        },
      });
    }

    if (tx.status === 'cancelled') {
      console.warn(`[PaymentSecurity AUDIT] Verification initiated for previously cancelled order ${razorpay_order_id}. Permitted only with valid cryptographic signature and authentic captured gateway proof.`);
    }

    // Authoritative email validation
    if (!tx.customerEmail || !tx.customerEmail.trim()) {
      return res.status(400).json({
        success: false,
        code: 'PAYMENT_CUSTOMER_EMAIL_MISSING',
        message: 'Original payment transaction has no valid customer email registered.',
      });
    }

    const authoritativeEmail = tx.customerEmail.trim().toLowerCase();

    // Client request email must NOT override or differ from authoritative transaction email
    if (email && email.trim().toLowerCase() !== authoritativeEmail) {
      console.warn(`[PaymentSecurity] Email ownership mismatch: client '${email}' vs record '${authoritativeEmail}'`);
      return res.status(403).json({
        success: false,
        code: 'PAYMENT_OWNERSHIP_MISMATCH',
        message: 'Payment verification failed: Submitted email does not match the order purchaser identity.',
      });
    }

    // Student identity match verification
    let authenticatedUserId: string | null = null;
    if (req.headers && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      try {
        const token = req.headers.authorization.split(' ')[1];
        const decoded: any = jwt.verify(token, JWT_SECRET);
        if (decoded && decoded.id) {
          authenticatedUserId = decoded.id;
        }
      } catch (_) { }
    }

    if (authenticatedUserId && tx.userId && tx.userId !== authenticatedUserId) {
      console.warn(`[PaymentSecurity] User ID ownership mismatch: token '${authenticatedUserId}' vs record '${tx.userId}'`);
      return res.status(403).json({
        success: false,
        code: 'PAYMENT_OWNERSHIP_MISMATCH',
        message: 'Payment verification failed: This order was initiated by a different user account.',
      });
    }

    // Amount and currency validation
    const expectedCurrency = (tx.currency || 'INR').trim().toUpperCase();
    if (req.body.currency && req.body.currency.trim().toUpperCase() !== expectedCurrency) {
      return res.status(400).json({
        success: false,
        code: 'PAYMENT_CURRENCY_MISMATCH',
        message: `Payment currency '${req.body.currency}' does not match original order currency '${expectedCurrency}'.`,
      });
    }

    const expectedAmountPaise = Math.round(Number(tx.amount) * 100);
    if (req.body.amount !== undefined && req.body.amount !== null && String(req.body.amount).trim() !== '') {
      const suppliedAmountPaise = Math.round(parseFloat(req.body.amount) * 100);
      if (suppliedAmountPaise !== expectedAmountPaise) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_AMOUNT_MISMATCH',
          message: 'Submitted payment amount does not match the original server order amount.',
        });
      }
    }

    // Gateway Key Resolution
    const keys = await resolveRazorpayKeys();
    const isProduction = process.env.NODE_ENV === 'production';

    if (isProduction && !keys.isConfigured) {
      return res.status(503).json({
        success: false,
        code: keys.error || 'LIVE_PAYMENT_GATEWAY_NOT_CONFIGURED',
        message: 'Payment verification failed: Live payment gateway is not configured.',
      });
    }

    const { keyId, keySecret } = keys;

    // Cryptographic Signature & Fail-Closed Gateway Verification
    if (keySecret && !keyId.includes('1DP5mmOlF5G5ag')) {
      if (!razorpay_signature) {
        await tx.update({ status: 'failed', failureReason: 'Missing payment signature' });
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_SIGNATURE_MISSING',
          message: 'Payment verification failed: Missing Razorpay cryptographic signature.',
        });
      }

      const generatedSignature = crypto
        .createHmac('sha256', keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');

      let isSignatureValid = false;
      try {
        isSignatureValid = crypto.timingSafeEqual(
          Buffer.from(generatedSignature, 'hex'),
          Buffer.from(razorpay_signature, 'hex')
        );
      } catch (_) {
        isSignatureValid = false;
      }

      if (!isSignatureValid) {
        console.warn(`[PaymentSecurity] Signature mismatch for order: ${razorpay_order_id}`);
        await tx.update({
          status: 'failed',
          paymentId: razorpay_payment_id,
          failureReason: 'Signature mismatch: unauthorized or altered transaction',
        });
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_SIGNATURE_MISMATCH',
          message: 'Security validation failed: Payment signature does not match.',
        });
      }

      // External Razorpay API REST Lookup with AbortSignal.timeout(6000) (Fail-Closed)
      let rzpRes: any;
      try {
        const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
        rzpRes = await fetch(`https://api.razorpay.com/v1/payments/${razorpay_payment_id}`, {
          headers: { Authorization: `Basic ${authHeader}` },
          signal: AbortSignal.timeout(6000),
        });
      } catch (fetchErr: any) {
        console.warn('[PaymentSecurity] Razorpay API network error:', fetchErr?.message);
        if (fetchErr.name === 'TimeoutError' || fetchErr.name === 'AbortError') {
          return res.status(504).json({
            success: false,
            code: 'PAYMENT_GATEWAY_TIMEOUT',
            message: 'Gateway verification request timed out. Please retry verification shortly.',
            recoverable: true,
          });
        }
        return res.status(502).json({
          success: false,
          code: 'PAYMENT_GATEWAY_UNREACHABLE',
          message: 'Unable to communicate with payment gateway. Please retry verification shortly.',
          recoverable: true,
        });
      }

      if (rzpRes.status === 401 || rzpRes.status === 403) {
        console.error('[PaymentSecurity CRITICAL] Razorpay API credentials rejected with 401/403');
        return res.status(503).json({
          success: false,
          code: 'GATEWAY_AUTHENTICATION_ERROR',
          message: 'Live payment gateway authentication failed. Please contact support.',
          recoverable: true,
        });
      }

      if (rzpRes.status === 404) {
        return res.status(404).json({
          success: false,
          code: 'PAYMENT_NOT_FOUND_ON_GATEWAY',
          message: 'Payment ID was not found on payment gateway.',
        });
      }

      if (rzpRes.status === 429) {
        return res.status(429).json({
          success: false,
          code: 'GATEWAY_RATE_LIMITED',
          message: 'Payment gateway rate limit reached. Please retry shortly.',
          recoverable: true,
        });
      }

      if (rzpRes.status >= 500) {
        return res.status(502).json({
          success: false,
          code: 'PAYMENT_GATEWAY_ERROR',
          message: 'Payment gateway reported a temporary server error. Please retry shortly.',
          recoverable: true,
        });
      }

      if (!rzpRes.ok) {
        return res.status(502).json({
          success: false,
          code: 'PAYMENT_GATEWAY_ERROR',
          message: `Gateway returned status code ${rzpRes.status}. Please retry shortly.`,
          recoverable: true,
        });
      }

      let paymentData: any;
      try {
        paymentData = await rzpRes.json();
      } catch (jsonErr: any) {
        return res.status(502).json({
          success: false,
          code: 'INVALID_GATEWAY_RESPONSE',
          message: 'Payment gateway returned a malformed response.',
          recoverable: true,
        });
      }

      // Check payment ID match
      if (paymentData.id && paymentData.id !== razorpay_payment_id) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_ID_MISMATCH',
          message: 'Gateway payment ID does not match the submitted payment ID.',
        });
      }

      // Check order ID match
      if (paymentData.order_id && paymentData.order_id !== razorpay_order_id) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_ORDER_MISMATCH',
          message: 'Razorpay payment record does not belong to the supplied order ID.',
        });
      }

      // Check amount match
      if (paymentData.amount !== undefined && Number(paymentData.amount) !== expectedAmountPaise) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_AMOUNT_MISMATCH',
          message: 'Actual payment amount from Razorpay does not match expected order amount.',
        });
      }

      // Check currency match
      if (paymentData.currency && paymentData.currency.toUpperCase() !== expectedCurrency) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_CURRENCY_MISMATCH',
          message: 'Actual payment currency from Razorpay does not match expected order currency.',
        });
      }

      // Check capture status (H-01 / H-02: Must be strictly captured)
      if (paymentData.status !== 'captured') {
        if (paymentData.status === 'authorized') {
          return res.status(400).json({
            success: false,
            code: 'PAYMENT_NOT_CAPTURED',
            message: "Payment is in 'authorized' status but has not been captured. Course access requires a captured payment.",
          });
        }
        if (paymentData.status === 'failed') {
          await tx.update({ status: 'failed', paymentId: razorpay_payment_id, failureReason: 'Payment declined at gateway' });
          return res.status(400).json({
            success: false,
            code: 'PAYMENT_FAILED_AT_GATEWAY',
            message: 'Payment was declined or failed at the bank.',
          });
        }
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_NOT_CAPTURED',
          message: `Payment status is '${paymentData.status}'. Only captured payments can be verified.`,
        });
      }

      // Check refund state
      if (paymentData.amount_refunded > 0 || paymentData.refund_status) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_REFUNDED',
          message: 'This payment has been refunded and cannot be used to unlock courses.',
        });
      }
    } else if (isProduction) {
      console.error('[PaymentSecurity CRITICAL] Bypassed signature check attempted in production!');
      return res.status(400).json({
        success: false,
        code: 'PAYMENT_VERIFICATION_REJECTED',
        message: 'Payment verification failed: Signature verification is required in production.',
      });
    }

    // ── PHASE B: ATOMIC DATABASE TRANSACTION WITH ROW LOCKING (C-01) ──
    const cleanAmount = Number(tx.amount) || 499;
    const resolvedCourseId = tx.courseId || courseId;
    const isCoursePurchase = Boolean(resolvedCourseId || tx.tierCode === 'COURSE');

    let targetCourse: any = null;
    if (resolvedCourseId) {
      try {
        targetCourse = await Course.findByPk(resolvedCourseId);
      } catch (_) { }
    }

    if (targetCourse) {
      const isStandaloneCourse = !targetCourse.levelCode || targetCourse.levelCode === 'NONE' || String(targetCourse.levelCode).trim() === '';
      if (isStandaloneCourse && !targetCourse.validityMonths) {
        const now = new Date();
        if (targetCourse.validityStartDate && new Date(targetCourse.validityStartDate) > now) {
          return res.status(400).json({
            message: 'Course enrollment has not opened yet. Payment cannot be verified.',
          });
        }
        if (targetCourse.validityEndDate && new Date(targetCourse.validityEndDate) < now) {
          return res.status(400).json({
            message: 'Course validity has expired. Payment cannot be verified for expired enrollment.',
          });
        }
      }
    }

    const resolvedTierCode = isCoursePurchase ? 'COURSE' : (tx.tierCode || tierCode);
    const resolvedTierName = isCoursePurchase ? (targetCourse?.title || tx.tierName) : (tx.tierName || tierName);
    const fullTierLabel = `${resolvedTierName} (${resolvedTierCode})`;

    let membershipExpiresAt: Date | null = null;
    if (!isCoursePurchase) {
      try {
        const matchedTier = await LevelTier.findOne({ where: { code: String(tierCode).trim().toUpperCase() } });
        if (matchedTier && matchedTier.validityDays && Number(matchedTier.validityDays) > 0) {
          membershipExpiresAt = new Date(Date.now() + Number(matchedTier.validityDays) * 24 * 60 * 60 * 1000);
        }
      } catch (_) { }
    }

    let transactionOutput: any = null;

    try {
      transactionOutput = await db.sequelize.transaction(async (t: any) => {
        // 1. Row-lock PaymentTransaction
        const lockedTx = await PaymentTransaction.findOne({
          where: { orderId: razorpay_order_id },
          lock: (t && t.LOCK && t.LOCK.UPDATE) ? t.LOCK.UPDATE : (db.Sequelize?.Transaction?.LOCK?.UPDATE || 'UPDATE'),
          transaction: t,
        });

        if (!lockedTx) {
          throw new Error('PAYMENT_TRANSACTION_MISSING_DURING_LOCK');
        }

        // Idempotency check inside row lock
        if (lockedTx.status === 'completed') {
          return { alreadyCompleted: true, lockedTx };
        }

        if (lockedTx.status === 'cancelled') {
          console.log(`[PaymentSecurity] Reconciling and recovering captured payment for previously cancelled order: ${razorpay_order_id}`);
        }

        // 2. Resolve / Create student user
        let user: any = await User.findOne({
          where: { email: authoritativeEmail },
          transaction: t,
        });

        if (user) {
          if (!isCoursePurchase) {
            await user.update({
              membershipLevel: fullTierLabel,
              rank: fullTierLabel,
              role: 'student',
              membershipExpiresAt,
            }, { transaction: t });
          }
        } else {
          const defaultPwd = password || 'ArtStudent@2026';
          const hashedPassword = await bcrypt.hash(defaultPwd, 10);

          user = await User.create({
            name: name || lockedTx.customerName || 'Art Student',
            email: authoritativeEmail,
            password: hashedPassword,
            phone: phone || lockedTx.customerPhone || '',
            role: 'student',
            membershipLevel: isCoursePurchase ? 'General Member' : fullTierLabel,
            rank: isCoursePurchase ? 'General Member' : fullTierLabel,
            membershipExpiresAt,
            points: 100,
            streak: 1,
          }, { transaction: t });
        }

        await lockedTx.update({ userId: user.id }, { transaction: t });

        // 3. UserCourse Enrollment (handling unique constraint safely)
        if (resolvedCourseId) {
          const enrolledAt = new Date();
          let expiresAt: Date | null = null;
          const validityMonths = targetCourse?.validityMonths ? Number(targetCourse.validityMonths) : null;
          if (validityMonths && validityMonths > 0) {
            const exp = new Date(enrolledAt);
            exp.setMonth(exp.getMonth() + validityMonths);
            expiresAt = exp;
          }

          try {
            const [uc, created] = await UserCourse.findOrCreate({
              where: { userId: user.id, courseId: resolvedCourseId },
              defaults: {
                userId: user.id,
                courseId: resolvedCourseId,
                status: 'enrolled',
                progress: 0,
                enrolledAt,
                expiresAt,
                validityMonths,
              },
              transaction: t,
            });

            if (!created) {
              await uc.update({
                status: 'enrolled',
                enrolledAt,
                expiresAt,
                validityMonths,
              }, { transaction: t });
            }
          } catch (ucErr: any) {
            // Concurrency-safe: if another concurrent transaction just inserted it, update it
            if (ucErr.name === 'SequelizeUniqueConstraintError') {
              const existingUc = await UserCourse.findOne({
                where: { userId: user.id, courseId: resolvedCourseId },
                transaction: t,
              });
              if (existingUc) {
                await existingUc.update({ status: 'enrolled', enrolledAt, expiresAt, validityMonths }, { transaction: t });
              }
            } else {
              throw ucErr;
            }
          }
        } else if (!isCoursePurchase && tierCode) {
          const cleanTier = tierCode.trim().toUpperCase();
          const tierHierarchy: Record<string, string[]> = {
            L0: ['L0'],
            L1: ['L0', 'L1'],
            L2: ['L0', 'L1', 'L2'],
            L3: ['L0', 'L1', 'L2', 'L3'],
            'L3+': ['L0', 'L1', 'L2', 'L3', 'L3+'],
          };
          const accessibleTiers = tierHierarchy[cleanTier] || [cleanTier];
          const tierCourses = await Course.findAll({
            where: {
              levelCode: { [Op.in]: accessibleTiers },
            },
            attributes: ['id'],
            transaction: t,
          });

          for (const tc of tierCourses) {
            try {
              const [uc, created] = await UserCourse.findOrCreate({
                where: { userId: user.id, courseId: tc.id },
                defaults: {
                  userId: user.id,
                  courseId: tc.id,
                  status: 'enrolled',
                  progress: 0,
                },
                transaction: t,
              });
              if (!created && uc.status !== 'enrolled') {
                await uc.update({ status: 'enrolled' }, { transaction: t });
              }
            } catch (ucErr: any) {
              if (ucErr.name === 'SequelizeUniqueConstraintError') {
                const existingUc = await UserCourse.findOne({
                  where: { userId: user.id, courseId: tc.id },
                  transaction: t,
                });
                if (existingUc && existingUc.status !== 'enrolled') {
                  await existingUc.update({ status: 'enrolled' }, { transaction: t });
                }
              } else {
                throw ucErr;
              }
            }
          }
        }

        // 4. Installment plan handling
        let studentInstallmentPlanRecord: any = null;
        if (user && isInstallment) {
          if (existingPlanId) {
            studentInstallmentPlanRecord = await StudentInstallmentPlan.findByPk(existingPlanId, { transaction: t });
            if (studentInstallmentPlanRecord) {
              const nextPaidCount = (studentInstallmentPlanRecord.paidInstallments || 0) + 1;
              const isCompleted = nextPaidCount >= studentInstallmentPlanRecord.totalInstallments;
              const nextDueDate = isCompleted
                ? null
                : computeNextDueDate(studentInstallmentPlanRecord.frequency || 'monthly', new Date());

              await studentInstallmentPlanRecord.update({
                paidInstallments: nextPaidCount,
                status: isCompleted ? 'completed' : 'active',
                nextDueDate,
                notes: `Paid installment ${nextPaidCount} of ${studentInstallmentPlanRecord.totalInstallments} on ${new Date().toISOString()}`,
              }, { transaction: t });

              if (isCompleted) {
                await Notification.create({
                  userId: user.id,
                  title: '🎓 All Installments Completed!',
                  message: `Congratulations! You have completed all ${studentInstallmentPlanRecord.totalInstallments} installments for ${studentInstallmentPlanRecord.tierName || resolvedTierName}.`,
                  type: 'milestone',
                  link: '/student/dashboard',
                  isRead: false,
                }, { transaction: t });
              }
            }
          } else {
            let parsedTotal = parseInt(totalInstallments, 10) || 3;
            const freq = planFrequency || 'monthly';
            try {
              const matchedTier = await LevelTier.findOne({ where: { code: resolvedTierCode.trim().toUpperCase() }, transaction: t });
              if (matchedTier) {
                if (Array.isArray(matchedTier.installmentPlans) && freq) {
                  const planMatch = matchedTier.installmentPlans.find((p: any) => p && p.frequency === freq);
                  if (planMatch && planMatch.totalInstallments && Number(planMatch.totalInstallments) >= 2) {
                    parsedTotal = Number(planMatch.totalInstallments);
                  }
                }
                if ((!parsedTotal || isNaN(parsedTotal)) && matchedTier.totalInstallments && Number(matchedTier.totalInstallments) >= 2) {
                  parsedTotal = Number(matchedTier.totalInstallments);
                }
              }
            } catch (_) { }
            const parsedInstAmount = parseFloat(installmentAmount) || cleanAmount;
            const nextDueDate = parsedTotal > 1 ? computeNextDueDate(freq, new Date()) : null;

            studentInstallmentPlanRecord = await StudentInstallmentPlan.create({
              userId: user.id,
              tierCode: resolvedTierCode,
              tierName: resolvedTierName,
              planId: planId || 'plan_' + Date.now(),
              planName: planName || `${resolvedTierName} Installment`,
              frequency: freq,
              installmentAmount: parsedInstAmount,
              totalInstallments: parsedTotal,
              paidInstallments: 1,
              totalAmount: parsedInstAmount * parsedTotal,
              nextDueDate,
              status: parsedTotal <= 1 ? 'completed' : 'active',
              notes: `Started installment plan on ${new Date().toISOString()}. Paid 1/${parsedTotal}.`,
            }, { transaction: t });
          }
        }

        // 5. Sales Record, Community Win & Notification
        let displayProductName = isCoursePurchase
          ? `Masterclass: ${resolvedTierName}`
          : `${resolvedTierName} Membership (${resolvedTierCode})`;

        if (isInstallment && studentInstallmentPlanRecord) {
          displayProductName = `${resolvedTierName} (Installment ${studentInstallmentPlanRecord.paidInstallments}/${studentInstallmentPlanRecord.totalInstallments})`;
        }

        await SalesRecord.create({
          userId: user.id,
          productName: displayProductName,
          amount: cleanAmount,
          date: new Date(),
        }, { transaction: t });

        await CommunityWin.create({
          userId: user.id,
          studentName: user.name,
          title: isCoursePurchase ? `Unlocked Course: ${resolvedTierName}!` : `Unlocked ${resolvedTierName} (${resolvedTierCode})!`,
          story: `${user.name} enrolled in ${resolvedTierName} to master resin art and commercial creations!`,
          badge: isCoursePurchase ? 'Masterclass Enrolled' : `${resolvedTierCode} Member`,
          amount: `₹${cleanAmount.toLocaleString('en-IN')}`,
          avatarUrl: user.avatarUrl || '',
        }, { transaction: t });

        let notifMessage = isCoursePurchase
          ? `You now have full access to ${resolvedTierName}! Enjoy your video lessons in the Course Library.`
          : `Welcome to ${resolvedTierName}! All video lessons and tools for ${resolvedTierCode} are now accessible in your Course Library.`;

        if (isInstallment && studentInstallmentPlanRecord) {
          const dueDateStr = studentInstallmentPlanRecord.nextDueDate
            ? new Date(studentInstallmentPlanRecord.nextDueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
            : 'N/A';
          notifMessage = `Installment ${studentInstallmentPlanRecord.paidInstallments}/${studentInstallmentPlanRecord.totalInstallments} for ${resolvedTierName} paid! Next installment due on ${dueDateStr}.`;
        }

        await Notification.create({
          userId: user.id,
          title: `🎉 ${resolvedTierName} Unlocked!`,
          message: notifMessage,
          type: 'milestone',
          read: false,
        }, { transaction: t });

        // 6. Finally update PaymentTransaction to 'completed'
        await lockedTx.update({
          status: 'completed',
          paymentId: razorpay_payment_id,
          signature: razorpay_signature || lockedTx.signature,
          paymentMethod: paymentMethod || lockedTx.paymentMethod,
          tierCode: resolvedTierCode,
          tierName: resolvedTierName,
          courseId: resolvedCourseId || lockedTx.courseId,
          paidAt: new Date(),
          failureReason: null,
        }, { transaction: t });

        return {
          alreadyCompleted: false,
          user,
          lockedTx,
          studentInstallmentPlanRecord,
        };
      });
    } catch (dbTxError: any) {
      console.error('[PaymentSecurity CRITICAL] Database transaction failed during verification:', dbTxError?.message);

      // Recovery path: The payment was confirmed captured by Razorpay, so DO NOT mark it as failed!
      // Retain it as 'pending' with failureReason = 'ENROLLMENT_TRANSACTION_RETRY_REQUIRED'
      // so verification retry or reconciliation can re-run enrollment without re-paying.
      try {
        await PaymentTransaction.update(
          {
            paymentId: razorpay_payment_id,
            failureReason: 'ENROLLMENT_TRANSACTION_RETRY_REQUIRED: Database transaction failed during access provisioning. Retry verification.',
          },
          { where: { orderId: razorpay_order_id, status: 'pending' } }
        );
      } catch (_) { }

      return res.status(500).json({
        success: false,
        code: 'ENROLLMENT_TRANSACTION_FAILED',
        message: 'Your payment was received, but activating your course access encountered a database error. Please refresh or retry in a few moments; your payment is safe.',
        recoverable: true,
      });
    }

    if (transactionOutput.alreadyCompleted) {
      return res.status(200).json({
        success: true,
        alreadyCompleted: true,
        message: 'Payment has already been verified and course access granted.',
        data: {
          orderId: transactionOutput.lockedTx.orderId,
          paymentId: transactionOutput.lockedTx.paymentId,
          status: transactionOutput.lockedTx.status,
        },
      });
    }

    const { user, studentInstallmentPlanRecord } = transactionOutput;

    // Automated WhatsApp Payment Confirmation (after successful commit; uses WA_TEMPLATE_PAYMENT_CONFIRMED if set)
    let paymentWaSent = false;
    let paymentWaTemplate: string | undefined;
    try {
      const studentPhone = user?.phone || phone;
      if (studentPhone) {
        const studentDisplay = name || user?.name || 'Art Student';
        const formattedAmt = cleanAmount.toLocaleString('en-IN');
        const tpl = resolveConfiguredWhatsAppTemplate('WA_TEMPLATE_PAYMENT_CONFIRMED', [
          studentDisplay,
          formattedAmt,
          resolvedTierName,
        ]);
        paymentWaSent = true;
        paymentWaTemplate = tpl.templateName || 'custom_text';
        sendWhatsAppNotification({
          userId: user?.id,
          phoneNumber: studentPhone,
          ...(tpl.templateName
            ? { templateName: tpl.templateName, parameters: tpl.parameters }
            : {
                text: `🎨 *Ravishing Art Hub — Payment Confirmed!*\n\nHi ${studentDisplay}, thank you for your payment of ₹${formattedAmt} for *${resolvedTierName}*.\n\nTransaction ID: ${razorpay_payment_id}\nYour course materials and student dashboard are now unlocked:\n${siteUrl()}/student/dashboard\n\nHappy Learning! ✨`,
              }),
        }).catch((err) => console.warn('⚠️ [WhatsApp Payment Notification Note]:', err?.message));
      }
    } catch (_) { }

    // Non-blocking Automation Workflow (PAYMENT_COMPLETED — strictly post-commit)
    try {
      dispatchWorkflowEvent({
        eventType: 'PAYMENT_COMPLETED',
        payload: {
          userId: user?.id,
          studentName: name || user?.name || undefined,
          studentEmail: email || user?.email || undefined,
          studentPhone: user?.phone || phone || undefined,
          tierName: resolvedTierName,
          courseName: isCoursePurchase ? resolvedTierName : undefined,
          amount: cleanAmount,
          paymentId: razorpay_payment_id,
          metadata: {
            directWhatsAppSent: paymentWaSent,
            directTemplateName: paymentWaTemplate,
          },
        },
      }).catch(() => {});
    } catch (_) { }

    let token = '';
    if (user) {
      token = jwt.sign(
        { id: user.id, email: user.email, role: user.role, name: user.name },
        JWT_SECRET,
        { expiresIn: '30d' }
      );
    }

    return res.status(200).json({
      success: true,
      message: `Payment verified! ${resolvedTierName} unlocked successfully.`,
      tierCode: resolvedTierCode,
      tierName: resolvedTierName,
      courseId: resolvedCourseId || null,
      isCoursePurchase,
      installmentPlan: studentInstallmentPlanRecord,
      paymentId: razorpay_payment_id,
      user: user
        ? {
          id: user.id,
          name: user.name,
          email: user.email,
          membershipLevel: user.membershipLevel,
          role: user.role,
        }
        : null,
      token,
    });
  } catch (error: any) {
    console.error('Error verifying payment:', error);
    return res.status(500).json({ message: 'Payment verification failed', error: error?.message });
  }
};

// ── GET ALL PAYMENT TRANSACTIONS & STATS (ADMIN) ──
export const getPaymentHistory = async (req: Request, res: Response): Promise<any> => {
  try {
    const { status, search } = req.query;

    const whereClause: any = {};

    if (status && status !== 'all') {
      whereClause.status = status;
    }

    if (search) {
      const searchStr = `%${String(search).trim()}%`;
      whereClause[Op.or] = [
        { customerName: { [Op.iLike]: searchStr } },
        { customerEmail: { [Op.iLike]: searchStr } },
        { orderId: { [Op.iLike]: searchStr } },
        { paymentId: { [Op.iLike]: searchStr } },
        { tierName: { [Op.iLike]: searchStr } },
      ];
    }

    const { page, limit, offset } = (() => {
      const p = Math.max(1, parseInt(String(req.query.page || 1), 10));
      const l = Math.min(200, Math.max(1, parseInt(String(req.query.limit || 50), 10)));
      return { page: p, limit: l, offset: (p - 1) * l };
    })();

    const { count, rows: transactions } = await PaymentTransaction.findAndCountAll({
      where: whereClause,
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    // Compute Summary Stats using SQL aggregates — NOT by loading all rows into JS
    const statsRows: any = await PaymentTransaction.findAll({
      attributes: [
        'status',
        [db.sequelize.fn('COUNT', db.sequelize.col('id')), 'count'],
        [db.sequelize.fn('COALESCE', db.sequelize.fn('SUM', db.sequelize.col('amount')), 0), 'totalAmount'],
      ],
      group: ['status'],
      raw: true,
    });

    let totalRevenue = 0;
    let completedCount = 0;
    let pendingCount = 0;
    let failedCount = 0;
    let totalAttempts = 0;

    for (const row of (statsRows || [])) {
      const c = parseInt(String(row.count || 0), 10);
      const amt = parseFloat(String(row.totalAmount || 0));
      totalAttempts += c;
      if (row.status === 'completed') {
        completedCount += c;
        totalRevenue += amt;
      } else if (row.status === 'pending') {
        pendingCount += c;
      } else if (row.status === 'failed' || row.status === 'cancelled') {
        failedCount += c;
      }
    }

    return res.status(200).json({
      success: true,
      transactions,
      total: count,
      page,
      totalPages: Math.ceil(count / limit),
      limit,
      stats: {
        totalRevenue,
        completedCount,
        pendingCount,
        failedCount,
        totalAttempts,
      },
    });
  } catch (error: any) {
    console.error('Error fetching payment history:', error);
    return res.status(500).json({ message: 'Failed to fetch payment history', error: error?.message });
  }
};

// ── DELETE TRANSACTION (ADMIN) ──
export const deletePaymentTransaction = async (req: Request, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    await PaymentTransaction.destroy({ where: { id } });
    return res.status(200).json({ success: true, message: 'Transaction record deleted' });
  } catch (error: any) {
    return res.status(500).json({ message: 'Failed to delete transaction', error: error?.message });
  }
};

// ── GET CURRENT STUDENT'S ACTIVE INSTALLMENT PLANS ──
export const getMyInstallmentPlans = async (req: any, res: Response): Promise<any> => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Authentication required' });

    const plans = await StudentInstallmentPlan.findAll({
      where: { userId },
      order: [['createdAt', 'DESC']],
    });

    return res.status(200).json({ success: true, plans });
  } catch (err: any) {
    return res.status(500).json({ message: 'Failed to fetch installment plans', error: err?.message });
  }
};

// ── GET ALL STUDENT INSTALLMENT PLANS (ADMIN) ──
export const getAllStudentInstallmentPlans = async (req: Request, res: Response): Promise<any> => {
  try {
    const plans = await StudentInstallmentPlan.findAll({
      include: [{ model: User, as: 'user', attributes: ['id', 'name', 'email', 'phone', 'membershipLevel'] }],
      order: [['nextDueDate', 'ASC'], ['createdAt', 'DESC']],
    });
    return res.status(200).json({ success: true, plans });
  } catch (err: any) {
    return res.status(500).json({ message: 'Failed to fetch installment plans', error: err?.message });
  }
};

function sendInstallmentWhatsAppSafe(plan: any, dueDateStr: string): { sent: boolean; templateName?: string } {
  try {
    const instPhone = (plan as any).user?.phone;
    if (!instPhone) return { sent: false };
    const stuName = (plan as any).user?.name || 'Student';
    const nextIdx = String((plan.paidInstallments || 0) + 1);
    const amtStr = String(plan.installmentAmount);
    const tierLabel = plan.tierName || 'Level 3';
    const tpl = resolveConfiguredWhatsAppTemplate('WA_TEMPLATE_INSTALLMENT_REMINDER', [
      stuName,
      nextIdx,
      amtStr,
      tierLabel,
      dueDateStr,
    ]);
    sendWhatsAppNotification({
      userId: plan.userId,
      phoneNumber: instPhone,
      ...(tpl.templateName
        ? { templateName: tpl.templateName, parameters: tpl.parameters }
        : {
            text: `🎨 *Ravishing Art Hub — Installment Reminder*\n\nHi ${stuName}, this is a friendly reminder that installment ${nextIdx}/${plan.totalInstallments} (₹${amtStr}) for *${tierLabel}* is scheduled for ${dueDateStr}.\n\nYou can pay your installment here:\n${siteUrl()}/student/dashboard\n\nThank you! ✨`,
          }),
    }).catch((err) => console.warn('⚠️ [WhatsApp Installment Notification Note]:', err?.message));
    return { sent: true, templateName: tpl.templateName || 'custom_text' };
  } catch (_) {
    return { sent: false };
  }
}

function dispatchInstallmentDueWorkflowSafe(
  plan: any,
  dueDateStr: string,
  waDispatch?: { sent: boolean; templateName?: string }
): void {
  try {
    const planUser = plan?.user;
    dispatchWorkflowEvent({
      eventType: 'INSTALLMENT_DUE',
      payload: {
        userId: plan.userId,
        studentName: planUser?.name || undefined,
        studentEmail: planUser?.email || undefined,
        studentPhone: planUser?.phone || undefined,
        tierName: plan.tierName || 'Level 3',
        amount: plan.installmentAmount,
        installmentIndex: (plan.paidInstallments || 0) + 1,
        dueDate: dueDateStr,
        metadata: {
          directWhatsAppSent: Boolean(waDispatch?.sent),
          directTemplateName: waDispatch?.templateName,
        },
      },
    }).catch(() => {});
  } catch (_) {}
}

// ── CHECK AND SEND DUE-DATE INSTALLMENT REMINDERS (AUTO/SCHEDULED/ADMIN) ──
export const checkAndSendInstallmentReminders = async (req?: Request, res?: Response): Promise<any> => {
  try {
    const threeDaysFromNow = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const plansToRemind = await StudentInstallmentPlan.findAll({
      where: {
        status: 'active',
        nextDueDate: { [Op.lte]: threeDaysFromNow },
        [Op.or]: [
          { lastReminderSentAt: null },
          { lastReminderSentAt: { [Op.lte]: oneDayAgo } },
        ],
      },
      include: [{ model: User, as: 'user', attributes: ['id', 'name', 'email', 'phone'] }],
    });

    let remindersSent = 0;
    for (const plan of plansToRemind) {
      const dueDateStr = plan.nextDueDate
        ? new Date(plan.nextDueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
        : 'soon';
      const isOverdue = plan.nextDueDate && new Date(plan.nextDueDate).getTime() < Date.now();

      const title = isOverdue
        ? '⚠️ Level 3 Installment Payment Overdue'
        : '🔔 Level 3 Installment Due Reminder';
      const message = isOverdue
        ? `Your Level 3 installment #${plan.paidInstallments + 1} of ₹${plan.installmentAmount} was due on ${dueDateStr}. Please pay now to avoid access interruption.`
        : `Reminder: Your Level 3 installment #${plan.paidInstallments + 1} of ₹${plan.installmentAmount} is due on ${dueDateStr}. Please complete your payment on time.`;

      await Notification.create({
        userId: plan.userId,
        title,
        message,
        type: isOverdue ? 'alert' : 'info',
        link: '/student/dashboard',
        isRead: false,
      });

      await plan.update({
        lastReminderSentAt: new Date(),
        status: isOverdue ? 'overdue' : 'active',
      });
      const autoWaRes = sendInstallmentWhatsAppSafe(plan, dueDateStr);
      dispatchInstallmentDueWorkflowSafe(plan, dueDateStr, autoWaRes);
      remindersSent++;
    }

    if (res) {
      return res.status(200).json({
        success: true,
        message: `Installment scan completed. Sent ${remindersSent} reminder notifications.`,
        remindersSent,
      });
    }
    return remindersSent;
  } catch (err: any) {
    console.error('Error checking installment reminders:', err);
    if (res) return res.status(500).json({ message: 'Failed to process reminders', error: err?.message });
  }
};

// ── MANUAL REMINDER TRIGGER FOR A SPECIFIC PLAN (ADMIN) ──
export const sendManualInstallmentReminder = async (req: Request, res: Response): Promise<any> => {
  try {
    const { planId } = req.params;
    const plan = await StudentInstallmentPlan.findByPk(planId, {
      include: [{ model: User, as: 'user', attributes: ['id', 'name', 'email', 'phone'] }],
    });

    if (!plan) return res.status(404).json({ message: 'Installment plan not found' });

    const dueDateStr = plan.nextDueDate
      ? new Date(plan.nextDueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
      : 'soon';

    await Notification.create({
      userId: plan.userId,
      title: '🔔 Level 3 Installment Payment Reminder',
      message: `Friendly reminder from Admin: Your Level 3 installment #${plan.paidInstallments + 1} of ₹${plan.installmentAmount} is scheduled for ${dueDateStr}.`,
      type: 'info',
      link: '/student/dashboard',
      isRead: false,
    });

    await plan.update({ lastReminderSentAt: new Date() });

    const manualWaRes = sendInstallmentWhatsAppSafe(plan, dueDateStr);
    dispatchInstallmentDueWorkflowSafe(plan, dueDateStr, manualWaRes);

    return res.status(200).json({
      success: true,
      message: `Reminder sent to ${(plan as any).user?.name || 'student'}!`,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Failed to send manual reminder', error: err?.message });
  }
};
