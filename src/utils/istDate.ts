/**
 * Reads a date typed in the admin / student screens. A value like "2026-12-20T20:00" (no timezone, which is what
 * <input type="datetime-local"> sends) means Indian time (IST), no matter where the server runs (Render runs in UTC).
 * Anything with an explicit timezone ("...Z", "+05:30") is read as is.
 */
export function parseIstDate(value: unknown): Date {
  if (value instanceof Date) return value;
  const s = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    return new Date(`${s.length === 16 ? s + ':00' : s}+05:30`);
  }
  return new Date(s);
}
