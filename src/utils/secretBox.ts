import crypto from 'crypto';

/**
 * Encrypts / decrypts secrets (like the Zoom Client Secret) before they are stored in the database, so a copy of the
 * database alone does not reveal them. AES-256-GCM.
 *
 * The key comes from ENCRYPTION_KEY if set, otherwise from JWT_SECRET (so nothing extra is needed to get started).
 * If that value is ever changed, the saved secrets cannot be read any more and must simply be typed in again.
 */
function key(): Buffer {
  const base = process.env.ENCRYPTION_KEY || process.env.JWT_SECRET || 'supersecretjwtkey_change_in_production';
  return crypto.createHash('sha256').update(base).digest();
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join(':');
}

/** Returns null when the value cannot be decrypted (wrong key or damaged). */
export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  try {
    const [v, iv, tag, data] = stored.split(':');
    if (v !== 'v1' || !iv || !tag || !data) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
