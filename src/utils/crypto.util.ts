import crypto from 'crypto';

/**
 * Versioned AES-256-GCM Cryptographic Utility for SystemSettings & Sensitive Secrets
 * Format: enc:v1:<iv_hex>:<authTag_hex>:<ciphertext_hex>
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12; // 96 bits recommended for GCM
const AUTH_TAG_LENGTH_BYTES = 16; // 128 bits
const VERSION_PREFIX = 'enc:v1:';

/**
 * Resolves and validates the dedicated 32-byte ENCRYPTION_KEY.
 * The key can be provided as:
 * - 64 hex characters (32 bytes)
 * - 44 base64 characters (32 bytes)
 * - Exact 32-character UTF-8 string
 */
export function getEncryptionKey(): Buffer {
  const rawKey = process.env.ENCRYPTION_KEY;

  if (!rawKey || !rawKey.trim()) {
    throw new Error('ENCRYPTION_KEY_MISSING: Dedicated ENCRYPTION_KEY environment variable is not set.');
  }

  const trimmed = rawKey.trim();

  // Strictly require exactly 64 hexadecimal characters (32 cryptographically secure bytes)
  if (trimmed.length === 64 && /^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  throw new Error(
    'ENCRYPTION_KEY_INVALID: ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 bytes). Arbitrary UTF-8 strings or malformed hex are rejected.'
  );
}

/**
 * Checks whether a given string is in the versioned encrypted format.
 */
export function isEncrypted(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return false;
  return value.startsWith(VERSION_PREFIX);
}

/**
 * Encrypts a plaintext secret using AES-256-GCM.
 * Generates a unique, cryptographically secure IV for every invocation.
 */
export function encryptSecret(plaintext: string): string {
  if (!plaintext || typeof plaintext !== 'string') {
    return '';
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return `${VERSION_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts an AES-256-GCM ciphertext.
 * Backward Compatibility Guarantee:
 * If the input does NOT start with `enc:v1:`, it is treated as an unencrypted legacy plaintext record
 * and returned safely as-is without crashing or corrupting data.
 */
export function decryptSecret(ciphertextOrPlaintext: string): string {
  if (!ciphertextOrPlaintext || typeof ciphertextOrPlaintext !== 'string') {
    return '';
  }

  // Safe backward compatibility: unencrypted plaintext is returned unchanged
  if (!isEncrypted(ciphertextOrPlaintext)) {
    return ciphertextOrPlaintext;
  }

  const parts = ciphertextOrPlaintext.split(':');
  // Format: ['enc', 'v1', ivHex, tagHex, dataHex]
  if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
    throw new Error('ENCRYPTION_FORMAT_INVALID: Unsupported ciphertext format.');
  }

  const [, , ivHex, tagHex, dataHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const encryptedData = Buffer.from(dataHex, 'hex');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error('ENCRYPTION_HEADER_INVALID: Malformed IV or authentication tag length.');
  }

  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  try {
    const decrypted = Buffer.concat([
      decipher.update(encryptedData),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch (err: any) {
    throw new Error('AUTHENTICATION_FAILED: Secret ciphertext tampering detected or invalid encryption key.');
  }
}

/**
 * Masks a sensitive secret for safe administrative display.
 * Example: 'rzp_live_12345678abcdef' -> 'rzp_••••••••cdef'
 */
export function maskSecret(secret?: string | null): string {
  if (!secret || typeof secret !== 'string') return '';
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return '••••••••';
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••••••${suffix}`;
}
