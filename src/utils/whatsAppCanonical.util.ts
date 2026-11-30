import crypto from 'crypto';

/**
 * Computes canonical length-prefixed serialization string and its SHA-256 digest
 * for semantic webhook deduplication and telemetry identity.
 */
export function computeCanonicalSemanticIdentity(
  wamid: string,
  status: string,
  recipientId: string,
  timestampRaw?: string | number | null,
  errorCode?: string | number | null,
  errorSubcode?: string | number | null
): { canonicalString: string; byteLength: number; sha256: string } {
  // 1. Strict timestamp normalization
  let normalizedTs = 'NO_TIMESTAMP';
  if (timestampRaw !== undefined && timestampRaw !== null && timestampRaw !== '') {
    const rawStr = String(timestampRaw).trim();
    if (!/^\d+$/.test(rawStr)) {
      throw new Error(`MALFORMED_TIMESTAMP: Non-integer numeric string "${rawStr}"`);
    }
    const parsed = parseInt(rawStr, 10);
    if (parsed < 1577836800 || parsed > 4102444800) {
      throw new Error(`MALFORMED_TIMESTAMP: Epoch value ${parsed} outside valid range 2020-2100`);
    }
    normalizedTs = String(parsed);
  }

  const codeStr = errorCode !== undefined && errorCode !== null ? String(errorCode).trim() : 'NO_ERROR';
  const subStr = errorSubcode !== undefined && errorSubcode !== null ? String(errorSubcode).trim() : 'NO_SUBCODE';

  // 2. Length-prefixed framing: wamid:<len>:<val>|status:<len>:<val>|...
  const canonicalString = [
    `wamid:${Buffer.byteLength(wamid, 'utf8')}:${wamid}`,
    `status:${Buffer.byteLength(status, 'utf8')}:${status}`,
    `recipient:${Buffer.byteLength(recipientId, 'utf8')}:${recipientId}`,
    `ts:${Buffer.byteLength(normalizedTs, 'utf8')}:${normalizedTs}`,
    `code:${Buffer.byteLength(codeStr, 'utf8')}:${codeStr}`,
    `sub:${Buffer.byteLength(subStr, 'utf8')}:${subStr}`,
  ].join('|');

  const byteLength = Buffer.byteLength(canonicalString, 'utf8');
  const sha256 = crypto.createHash('sha256').update(canonicalString, 'utf8').digest('hex');

  return { canonicalString, byteLength, sha256 };
}

/**
 * Verifies Meta WhatsApp Cloud API webhook HMAC-SHA256 signature (x-hub-signature-256).
 */
export function verifyMetaWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader?: string,
  appSecret?: string
): boolean {
  if (!signatureHeader || !appSecret) {
    return false;
  }

  const parts = signatureHeader.split('=');
  if (parts.length !== 2 || parts[0] !== 'sha256') {
    return false;
  }

  const expectedSignature = parts[1];
  const hmac = crypto.createHmac('sha256', appSecret);
  const digest = hmac.update(rawBody).digest('hex');

  try {
    return crypto.timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(expectedSignature, 'hex'));
  } catch {
    return false;
  }
}
