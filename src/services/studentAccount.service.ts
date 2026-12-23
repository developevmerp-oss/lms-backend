import crypto from 'crypto';
import bcrypt from 'bcrypt';
import db from '../models';

const { User, Skill } = db;

/**
 * What happened to the person's login when they registered for a webinar:
 *  created: a new student account was made, tempPassword is the password to email them (shown once, never stored in plain)
 *  otherwise: they already had an account (or it could not be made), so the email tells them to use their own password
 */
export type WebinarAccount = { created: true; tempPassword: string } | { created: false };

// No look-alike characters (0/O, 1/l/I) so the password is easy to read from an email
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateTempPassword(length = 10): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

/**
 * Makes sure a webinar registrant can log in. A new student account (same defaults as the normal sign-up) gets a
 * random temporary password. An existing account is never touched, so nobody's password is ever overwritten.
 * Never throws: a failure here must not break the webinar registration.
 */
export async function ensureStudentAccount(input: {
  name: string;
  email: string;
  phone?: string | null;
  city?: string | null;
}): Promise<WebinarAccount> {
  try {
    const email = (input.email || '').trim().toLowerCase();
    if (!email) return { created: false };

    const existing = await User.findOne({ where: { email } });
    if (existing) return { created: false };

    const tempPassword = generateTempPassword();
    const user = await User.create({
      name: (input.name || 'Student').trim(),
      email,
      password: await bcrypt.hash(tempPassword, 10),
      role: 'student',
      city: input.city || null,
      phone: input.phone || null,
      membershipLevel: 'GENERAL',
      rank: 'General Member',
      points: 0,
      xpPoints: 0,
      streak: 1,
    });
    if (Skill) await Skill.create({ userId: user.id, level: 'Beginner' }).catch(() => {});
    return { created: true, tempPassword };
  } catch (err) {
    // For example two registrations for the same email at the same moment: the other one created the account
    console.error('[webinar-account] could not create the student account:', (err as Error).message);
    return { created: false };
  }
}
