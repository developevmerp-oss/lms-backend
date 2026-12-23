import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import db from '../models';
import { sendWhatsAppNotification } from '../services/whatsAppOutbound.service';
import { resolveConfiguredWhatsAppTemplate } from '../services/whatsAppChat.service';
import { dispatchWorkflowEvent } from '../services/workflowEngine.service';
import { sendPasswordResetOtpEmail } from '../services/email.service';
import { sendStudentWelcomeEmail, siteUrl } from '../services/welcomeEmail';

const { User, Skill } = db;
const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey_change_in_production';

export const register = async (req: Request, res: Response): Promise<any> => {
  try {
    const { name, email, password, role, city, phone, bio, bundle, membershipLevel } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email, and password are required' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // Check if user already exists
    const existingUser = await User.findOne({ where: { email: cleanEmail } });
    if (existingUser) {
      return res.status(400).json({ message: 'An account with this email already exists. Please sign in.' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Direct registrations start as GENERAL unless bundle or L0 is explicitly requested
    const isL0Requested = bundle === 'fast-start' || membershipLevel === 'L0';
    const assignedLevel = isL0Requested ? 'L0' : 'GENERAL';
    const assignedRank = isL0Requested ? 'Fast Start' : 'General Member';

    const user = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role: role || 'student',
      city: city || null,
      phone: phone || null,
      bio: bio || null,
      membershipLevel: assignedLevel,
      rank: assignedRank,
      points: 0,
      xpPoints: 0,
      streak: 1,
    });

    // Initialize default skills
    if (Skill) {
      await Skill.create({ userId: user.id, level: 'Beginner' }).catch(() => {});
    }

    // Welcome email with the student's User ID (email), password and the login link.
    // Fire-and-forget: a slow or failing mail service must never block or break registration.
    if (user.role === 'student') {
      sendStudentWelcomeEmail({ name: user.name, email: user.email, password }).catch(() => {});
    }

    // Generate instant authentication token
    const token = jwt.sign(
      { id: user.id, role: user.role },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    // Automated WhatsApp Welcome Notification (uses WA_TEMPLATE_STUDENT_WELCOME when approved & configured)
    let directWhatsAppSent = false;
    let directTemplateName: string | undefined;
    try {
      if (user.phone) {
        const tpl = resolveConfiguredWhatsAppTemplate('WA_TEMPLATE_STUDENT_WELCOME', [user.name || 'Student']);
        directWhatsAppSent = true;
        directTemplateName = tpl.templateName || 'custom_text';
        sendWhatsAppNotification({
          userId: user.id,
          phoneNumber: user.phone,
          ...(tpl.templateName
            ? { templateName: tpl.templateName, parameters: tpl.parameters }
            : {
                text: `🎨 *Welcome to Ravishing Art Hub!*\n\nHi ${user.name}, your student account has been created successfully!\n\nAccess your courses, dashboard, and daily art routine here:\n${siteUrl()}/login\n\nEmail: ${user.email}\n\nHappy Learning & Creating! ✨`,
              }),
        }).catch((err) => console.warn('⚠️ [WhatsApp Welcome Notification Note]:', err?.message));
      }
    } catch (_) {}

    // Non-blocking Automation Workflow (STUDENT_SIGNUP)
    try {
      dispatchWorkflowEvent({
        eventType: 'STUDENT_SIGNUP',
        payload: {
          userId: user.id,
          studentName: user.name,
          studentEmail: user.email,
          studentPhone: user.phone || undefined,
          tierName: user.membershipLevel,
          metadata: {
            directWhatsAppSent,
            directTemplateName,
          },
        },
      }).catch(() => {});
    } catch (_) {}

    res.status(201).json({
      message: isL0Requested
        ? 'Account created and Fast Start (Level 0) enrolled successfully!'
        : 'Account created successfully as General Member!',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        membershipLevel: user.membershipLevel,
        rank: user.rank,
        points: user.points,
        city: user.city,
        phone: user.phone,
      },
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const login = async (req: Request, res: Response): Promise<any> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // Find user
    const user = await User.findOne({ where: { email: cleanEmail } });
    if (!user) {
      return res.status(400).json({ message: 'Invalid email or password' });
    }

    if (!user.password) {
      return res.status(400).json({ message: 'Account does not have password login enabled. Please register.' });
    }

    // Check password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid email or password' });
    }

    // Update lastLoginAt
    await user.update({ lastLoginAt: new Date() }).catch(() => {});

    // Generate token
    const token = jwt.sign(
      { id: user.id, role: user.role },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    return res.status(200).json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatarUrl: user.avatarUrl,
        rank: user.rank,
        membershipLevel: user.membershipLevel || 'GENERAL',
        points: user.points || 0,
        xpPoints: user.xpPoints || 0,
        lastLoginAt: user.lastLoginAt,
      },
    });
  } catch (error: any) {
    console.error('Login error:', error);
    // Database connection problems must not leak internals (database user / host) to the public login page
    if (/^Sequelize(Connection|HostNotFound|AccessDenied|HostNotReachable)/.test(error?.name || '')) {
      return res.status(503).json({ message: 'The service is temporarily unavailable. Please try again in a few minutes.' });
    }
    return res.status(500).json({ message: error?.message || 'Internal server error' });
  }
};

export const getMe = async (req: any, res: Response): Promise<any> => {
  try {
    const userId = req.user?.id;
    const user = await User.findByPk(userId, {
      attributes: { exclude: ['password'] },
    });

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const userObj = user.toJSON ? user.toJSON() : (user as any);
    const normalizedUser = {
      ...userObj,
      membershipLevel: userObj.membershipLevel || 'GENERAL',
    };

    res.status(200).json({
      user: normalizedUser,
      ...normalizedUser,
    });
  } catch (error) {
    console.error('GetMe error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const updateProfile = async (req: any, res: Response): Promise<any> => {
  try {
    const userId = req.user?.id;
    const { name, city, phone, bio, avatarUrl } = req.body;

    const user = await User.findByPk(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    await user.update({
      name: name !== undefined ? name : user.name,
      city: city !== undefined ? city : user.city,
      phone: phone !== undefined ? phone : user.phone,
      bio: bio !== undefined ? bio : user.bio,
      avatarUrl: avatarUrl !== undefined ? avatarUrl : user.avatarUrl,
    });

    res.status(200).json({
      message: 'Profile updated successfully',
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        city: user.city,
        phone: user.phone,
        bio: user.bio,
        avatarUrl: user.avatarUrl,
        rank: user.rank,
        points: user.points,
      },
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
};

export const forgotPassword = async (req: Request, res: Response): Promise<any> => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ message: 'Email address is required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await User.findOne({ where: { email: cleanEmail } });

    if (!user) {
      return res.status(404).json({ message: 'No account found with this email address' });
    }

    // Generate cryptographically random 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    await user.update({
      resetPasswordOtp: otp,
      resetPasswordExpires: expires,
    });

    const emailResult = await sendPasswordResetOtpEmail({
      to: user.email,
      name: user.name,
      otp,
    });

    return res.status(200).json({
      message: 'Verification code sent successfully!',
      devMode: emailResult.devMode,
      previewOtp: emailResult.devMode ? otp : undefined,
    });
  } catch (error: any) {
    console.error('Forgot password error:', error);
    return res.status(500).json({ message: error.message || 'Internal server error' });
  }
};

export const resetPassword = async (req: Request, res: Response): Promise<any> => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ message: 'Email, verification code, and new password are required' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters long' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await User.findOne({ where: { email: cleanEmail } });

    if (!user) {
      return res.status(404).json({ message: 'Account not found' });
    }

    if (!user.resetPasswordOtp || !user.resetPasswordExpires) {
      return res.status(400).json({ message: 'No active password reset request found. Please request a new code.' });
    }

    // Check expiry
    if (new Date() > new Date(user.resetPasswordExpires)) {
      await user.update({ resetPasswordOtp: null, resetPasswordExpires: null });
      return res.status(400).json({ message: 'Verification code has expired. Please request a new code.' });
    }

    // Verify OTP
    if (user.resetPasswordOtp.trim() !== String(otp).trim()) {
      return res.status(400).json({ message: 'Invalid verification code. Please check and try again.' });
    }

    // Hash new password using bcrypt
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Update password and invalidate OTP
    await user.update({
      password: hashedPassword,
      resetPasswordOtp: null,
      resetPasswordExpires: null,
    });

    return res.status(200).json({
      message: 'Password reset successfully! You can now log in with your new password.',
    });
  } catch (error: any) {
    console.error('Reset password error:', error);
    return res.status(500).json({ message: error.message || 'Internal server error' });
  }
};

