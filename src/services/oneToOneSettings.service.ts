import { OneToOneSetting } from '../models/oneToOneAvailability';

/**
 * All 1:1 settings, editable by the admin (Admin -> 1:1 Consultations -> Settings). Stored as one JSON document so
 * every rule is dynamic: nothing here is hard-coded in the booking, refund or missed-class logic.
 */

export type RefundRule = { hoursBefore: number; percent: number };

export type OneToOneSettings = {
  enabled: boolean;
  prices: { minutes: number; price: number }[]; // price in rupees
  priceIncludesGst: boolean;
  levelDiscounts: Record<string, number>; // membership level code -> % off
  slots: { gapMinutes: number; holdMinutes: number; minNoticeHours: number; bookingWindowDays: number; maxUpcomingPerStudent: number };
  refundRules: RefundRule[]; // cancelled at least `hoursBefore` hours ahead -> `percent` back. Less than the smallest = 0%.
  studentMissedPercent: number;
  adminMissedPercent: number;
  adminMissedNeedsApproval: boolean;
  lateMinutes: number;
  studentReschedule: { maxTimes: number; cutoffHours: number };
  reportWindowHours: number;
  terms: { version: number; body: string; updatedAt: string | null };
  invoices: { enabled: boolean; businessName: string; gstNumber: string; address: string; prefix: string; gstRate: number };
  reminders: { enabled: boolean; firstHours: number; lastHours: number; sendEmail: boolean };
};

export const LEVEL_CODES = ['GENERAL', 'L0', 'L1', 'L2', 'L3', 'L3+'] as const;

const DEFAULT_TERMS = `1:1 Consultation: Terms and Conditions

1. Booking. A 1:1 consultation is a private online session with your mentor on Zoom. Your booking is confirmed when you accept these terms and, for a paid slot, when your payment succeeds.

2. Join on time. Join with the Join button in your student dashboard. If you have not joined within the late limit shown below, the session is marked as missed and is not refunded.

3. Rescheduling and cancelling. The reschedule and refund rules shown on the booking page apply. They are saved with your booking when you pay.

4. If the mentor cannot attend. If the mentor does not start the session, you will be refunded after review.

5. Behaviour. The session is for your learning. Recording or sharing the session without permission is not allowed.

6. Refunds are sent to the original payment method and can take several working days to show in your account.

By ticking the box you confirm that you have read and agree to these terms.`;

export const DEFAULT_SETTINGS: OneToOneSettings = {
  enabled: true,
  prices: [
    { minutes: 30, price: 999 },
    { minutes: 60, price: 1800 },
  ],
  priceIncludesGst: true,
  levelDiscounts: { GENERAL: 0, L0: 0, L1: 0, L2: 0, L3: 0, 'L3+': 0 },
  slots: { gapMinutes: 10, holdMinutes: 10, minNoticeHours: 4, bookingWindowDays: 30, maxUpcomingPerStudent: 3 },
  refundRules: [
    { hoursBefore: 48, percent: 100 },
    { hoursBefore: 24, percent: 75 },
    { hoursBefore: 4, percent: 50 },
  ],
  studentMissedPercent: 0,
  adminMissedPercent: 100,
  adminMissedNeedsApproval: true,
  lateMinutes: 15,
  studentReschedule: { maxTimes: 1, cutoffHours: 4 },
  reportWindowHours: 24,
  terms: { version: 1, body: DEFAULT_TERMS, updatedAt: null },
  invoices: { enabled: false, businessName: '', gstNumber: '', address: '', prefix: 'RAH', gstRate: 18 },
  reminders: { enabled: true, firstHours: 24, lastHours: 1, sendEmail: true },
};

export class SettingsError extends Error {}

const KEY = 'default';

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const clampNum = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : fallback;
};
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Stored settings filled in with defaults for anything missing (so new settings appear without a migration). */
function withDefaults(stored: any): OneToOneSettings {
  const d = DEFAULT_SETTINGS;
  const s = stored && typeof stored === 'object' ? stored : {};
  return {
    ...d,
    ...s,
    levelDiscounts: { ...d.levelDiscounts, ...(s.levelDiscounts || {}) },
    slots: { ...d.slots, ...(s.slots || {}) },
    studentReschedule: { ...d.studentReschedule, ...(s.studentReschedule || {}) },
    terms: { ...d.terms, ...(s.terms || {}) },
    invoices: { ...d.invoices, ...(s.invoices || {}) },
    reminders: { ...d.reminders, ...(s.reminders || {}) },
    prices: Array.isArray(s.prices) && s.prices.length ? s.prices : d.prices,
    refundRules: Array.isArray(s.refundRules) ? s.refundRules : d.refundRules,
  };
}

export async function getSettings(): Promise<OneToOneSettings> {
  const row: any = await OneToOneSetting.findOne({ where: { key: KEY } });
  return withDefaults(row?.data);
}

/** Checks everything the admin typed. Throws SettingsError with a plain-language message. */
export function sanitizeSettings(input: any, current: OneToOneSettings): OneToOneSettings {
  const i = input && typeof input === 'object' ? input : {};

  // prices
  const prices: { minutes: number; price: number }[] = [];
  const seen = new Set<number>();
  for (const p of Array.isArray(i.prices) ? i.prices : current.prices) {
    const minutes = clampInt(p?.minutes, 10, 240, 0);
    if (!minutes) throw new SettingsError('Each price needs a session length between 10 and 240 minutes.');
    if (seen.has(minutes)) throw new SettingsError(`The length ${minutes} minutes is listed twice in Pricing.`);
    seen.add(minutes);
    prices.push({ minutes, price: clampNum(p?.price, 0, 1000000, 0) });
  }
  if (prices.length === 0) throw new SettingsError('Add at least one price.');
  prices.sort((a, b) => a.minutes - b.minutes);

  // level discounts
  const levelDiscounts: Record<string, number> = {};
  for (const code of LEVEL_CODES) {
    levelDiscounts[code] = clampInt((i.levelDiscounts || current.levelDiscounts || {})[code], 0, 100, 0);
  }

  // refund table
  const refundRules: RefundRule[] = [];
  const hours = new Set<number>();
  const rawRules = Array.isArray(i.refundRules) ? i.refundRules : current.refundRules;
  if (rawRules.length > 12) throw new SettingsError('The refund table can have up to 12 rows.');
  for (const r of rawRules) {
    const hoursBefore = Number(r?.hoursBefore);
    const percent = Number(r?.percent);
    if (!Number.isFinite(hoursBefore) || hoursBefore < 0 || hoursBefore > 24 * 90) throw new SettingsError('Each refund row needs the hours before the class (0 to 2160).');
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new SettingsError('Each refund row needs a percentage from 0 to 100.');
    if (hours.has(Math.round(hoursBefore * 100) / 100)) throw new SettingsError(`The refund table has two rows for ${hoursBefore} hours.`);
    hours.add(Math.round(hoursBefore * 100) / 100);
    refundRules.push({ hoursBefore: Math.round(hoursBefore * 100) / 100, percent: Math.round(percent * 100) / 100 });
  }
  refundRules.sort((a, b) => b.hoursBefore - a.hoursBefore);

  // terms: a changed text becomes a new version, so each booking can store what the student accepted
  const termsBody = typeof i.terms?.body === 'string' ? i.terms.body.trim().slice(0, 20000) : current.terms.body;
  if (!termsBody) throw new SettingsError('The Terms and Conditions text cannot be empty.');
  const termsChanged = termsBody !== current.terms.body;

  const sl = i.slots || {};
  const rs = i.studentReschedule || {};
  const inv = i.invoices || {};
  const rm = i.reminders || {};
  return {
    enabled: i.enabled === undefined ? current.enabled : Boolean(i.enabled),
    prices,
    priceIncludesGst: i.priceIncludesGst === undefined ? current.priceIncludesGst : Boolean(i.priceIncludesGst),
    levelDiscounts,
    slots: {
      gapMinutes: clampInt(sl.gapMinutes ?? current.slots.gapMinutes, 0, 120, current.slots.gapMinutes),
      holdMinutes: clampInt(sl.holdMinutes ?? current.slots.holdMinutes, 3, 60, current.slots.holdMinutes),
      minNoticeHours: clampInt(sl.minNoticeHours ?? current.slots.minNoticeHours, 0, 168, current.slots.minNoticeHours),
      bookingWindowDays: clampInt(sl.bookingWindowDays ?? current.slots.bookingWindowDays, 1, 90, current.slots.bookingWindowDays),
      maxUpcomingPerStudent: clampInt(sl.maxUpcomingPerStudent ?? current.slots.maxUpcomingPerStudent, 1, 20, current.slots.maxUpcomingPerStudent),
    },
    refundRules,
    studentMissedPercent: clampInt(i.studentMissedPercent ?? current.studentMissedPercent, 0, 100, 0),
    adminMissedPercent: clampInt(i.adminMissedPercent ?? current.adminMissedPercent, 0, 100, 100),
    adminMissedNeedsApproval: i.adminMissedNeedsApproval === undefined ? current.adminMissedNeedsApproval : Boolean(i.adminMissedNeedsApproval),
    lateMinutes: clampInt(i.lateMinutes ?? current.lateMinutes, 1, 120, current.lateMinutes),
    studentReschedule: {
      maxTimes: clampInt(rs.maxTimes ?? current.studentReschedule.maxTimes, 0, 10, current.studentReschedule.maxTimes),
      cutoffHours: clampInt(rs.cutoffHours ?? current.studentReschedule.cutoffHours, 0, 168, current.studentReschedule.cutoffHours),
    },
    reportWindowHours: clampInt(i.reportWindowHours ?? current.reportWindowHours, 1, 168, current.reportWindowHours),
    terms: {
      version: termsChanged ? (current.terms.version || 1) + 1 : current.terms.version || 1,
      body: termsBody,
      updatedAt: termsChanged ? new Date().toISOString() : current.terms.updatedAt,
    },
    invoices: {
      enabled: inv.enabled === undefined ? current.invoices.enabled : Boolean(inv.enabled),
      businessName: inv.businessName === undefined ? current.invoices.businessName : str(inv.businessName, 150),
      gstNumber: inv.gstNumber === undefined ? current.invoices.gstNumber : str(inv.gstNumber, 20).toUpperCase(),
      address: inv.address === undefined ? current.invoices.address : str(inv.address, 400),
      prefix: inv.prefix === undefined ? current.invoices.prefix : str(inv.prefix, 10).toUpperCase() || 'RAH',
      gstRate: clampInt(inv.gstRate ?? current.invoices.gstRate, 0, 28, current.invoices.gstRate),
    },
    reminders: {
      enabled: rm.enabled === undefined ? current.reminders.enabled : Boolean(rm.enabled),
      firstHours: clampInt(rm.firstHours ?? current.reminders.firstHours, 2, 168, current.reminders.firstHours),
      lastHours: clampInt(rm.lastHours ?? current.reminders.lastHours, 1, 24, current.reminders.lastHours),
      sendEmail: rm.sendEmail === undefined ? current.reminders.sendEmail : Boolean(rm.sendEmail),
    },
  };
}

export async function saveSettings(input: any): Promise<OneToOneSettings> {
  const current = await getSettings();
  const next = sanitizeSettings(input, current);
  const row: any = await OneToOneSetting.findOne({ where: { key: KEY } });
  if (row) await row.update({ data: next });
  else await OneToOneSetting.create({ key: KEY, data: next });
  return next;
}

/* ---------------------------------------------------------------- pricing helpers */

/** Membership level code of a student, using the same names the rest of the app uses. */
export function levelCodeOf(user: { membershipLevel?: string | null; rank?: string | null } | null | undefined): string {
  const raw = `${user?.membershipLevel || ''} ${user?.rank || ''}`.toUpperCase();
  if (!raw.trim()) return 'GENERAL';
  if (raw.includes('L3+') || raw.includes('MASTER')) return 'L3+';
  if (raw.includes('L3') || raw.includes('DIAMOND') || raw.includes('RENAISSANCE')) return 'L3';
  if (raw.includes('L2') || raw.includes('GOLD')) return 'L2';
  if (raw.includes('L1') || raw.includes('SILVER')) return 'L1';
  if (raw.includes('L0') || raw.includes('FAST')) return 'L0';
  return 'GENERAL';
}

export type PriceQuote = { listPaise: number; discountPercent: number; finalPaise: number; isFree: boolean; reason: 'free_slot' | 'discount' | 'paid' | 'no_price' };

/** The server decides every price. A free slot or a 100% discount means no payment. */
export function quotePrice(settings: OneToOneSettings, minutes: number, levelCode: string, slotIsFree: boolean): PriceQuote {
  const row = settings.prices.find((p) => p.minutes === minutes);
  const listPaise = Math.round((row?.price ?? 0) * 100);
  if (slotIsFree) return { listPaise, discountPercent: 0, finalPaise: 0, isFree: true, reason: 'free_slot' };
  if (!row) return { listPaise: 0, discountPercent: 0, finalPaise: 0, isFree: false, reason: 'no_price' };
  const discountPercent = settings.levelDiscounts[levelCode] || 0;
  const finalPaise = Math.max(0, Math.round((listPaise * (100 - discountPercent)) / 100));
  return { listPaise, discountPercent, finalPaise, isFree: finalPaise === 0, reason: finalPaise === 0 ? 'free_slot' : discountPercent ? 'discount' : 'paid' };
}

/** The rules a student saw and accepted. Saved with the booking so later changes only affect new bookings. */
export function rulesSnapshot(s: OneToOneSettings) {
  return {
    refundRules: s.refundRules,
    studentMissedPercent: s.studentMissedPercent,
    adminMissedPercent: s.adminMissedPercent,
    adminMissedNeedsApproval: s.adminMissedNeedsApproval,
    lateMinutes: s.lateMinutes,
    studentReschedule: s.studentReschedule,
    reportWindowHours: s.reportWindowHours,
    gstRate: s.invoices.gstRate, // an invoice later uses the rate the booking was made under
  };
}

/** Refund % for a cancellation `hoursBefore` hours ahead, from the saved table (0 when below every row). */
export function refundPercentFor(rules: RefundRule[], hoursBefore: number): number {
  const sorted = [...rules].sort((a, b) => b.hoursBefore - a.hoursBefore);
  const hit = sorted.find((r) => hoursBefore >= r.hoursBefore);
  return hit ? hit.percent : 0;
}
