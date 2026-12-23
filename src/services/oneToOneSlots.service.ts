import { Op } from 'sequelize';
import OneToOneSlot from '../models/oneToOneSlot';

/**
 * Slots are rows the admin creates (one at a time, or for a whole week / month / date range in one go, in Indian time),
 * so a slot can be marked free, blocked, held while a student pays, or booked. A slot is claimed with one conditional
 * update, so two students can never get the same slot.
 */

const IST_MS = 5.5 * 3600e3;
const DAY_MS = 86400e3;
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export type PlannedSlot = { startsAt: Date; endsAt: Date; minutes: number };

export interface SlotPlanInput {
  from: string; // YYYY-MM-DD (IST), inclusive
  to: string; // YYYY-MM-DD (IST), inclusive
  weekdays: number[]; // 0 = Sunday ... 6 = Saturday
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  minutes: number;
  gapMinutes: number;
}

/** Pure: every slot that fits the pattern between two Indian dates. Slots already in the past are left out. */
export function planSlots(input: SlotPlanInput, nowMs: number = Date.now()): PlannedSlot[] {
  const out: PlannedSlot[] = [];
  const first = Date.parse(`${input.from}T00:00:00Z`);
  const last = Date.parse(`${input.to}T00:00:00Z`);
  if (Number.isNaN(first) || Number.isNaN(last) || last < first) return out;
  const days = new Set(input.weekdays);
  const pitch = (input.minutes + input.gapMinutes) * 60e3;
  for (let d = first; d <= last; d += DAY_MS) {
    if (!days.has(new Date(d).getUTCDay())) continue;
    const dayStart = d - IST_MS; // midnight in India, as a real instant
    const limit = dayStart + toMin(input.endTime) * 60e3;
    for (let t = dayStart + toMin(input.startTime) * 60e3; t + input.minutes * 60e3 <= limit; t += pitch) {
      if (t > nowMs) out.push({ startsAt: new Date(t), endsAt: new Date(t + input.minutes * 60e3), minutes: input.minutes });
    }
  }
  return out;
}

/** Puts expired holds back on sale. */
export async function releaseExpiredHolds(now: Date = new Date()): Promise<number> {
  const [n] = await OneToOneSlot.update(
    { status: 'open', heldBy: null, heldUntil: null } as any,
    { where: { status: 'held', heldUntil: { [Op.lt]: now } } }
  );
  return n as number;
}

/**
 * Stores the planned slots, skipping any that would overlap a slot that already exists (whatever its status),
 * so nothing is ever double-booked or overwritten.
 */
export async function createPlannedSlots(planned: PlannedSlot[], isFree: boolean): Promise<{ created: number; skipped: number }> {
  if (!planned.length) return { created: 0, skipped: 0 };
  const rangeStart = planned[0].startsAt;
  const rangeEnd = planned[planned.length - 1].endsAt;
  const existing: any[] = await OneToOneSlot.findAll({
    where: { startsAt: { [Op.lt]: rangeEnd }, endsAt: { [Op.gt]: rangeStart } },
    attributes: ['startsAt', 'endsAt'],
  });
  const taken = existing.map((e) => [new Date(e.startsAt).getTime(), new Date(e.endsAt).getTime()]);
  const fresh = planned.filter((p) => {
    const a = p.startsAt.getTime();
    const b = p.endsAt.getTime();
    return !taken.some(([s, e]) => s < b && e > a);
  });
  if (fresh.length) {
    await OneToOneSlot.bulkCreate(
      fresh.map((p) => ({ startsAt: p.startsAt, endsAt: p.endsAt, minutes: p.minutes, isFree })),
      { ignoreDuplicates: true } as any
    );
  }
  return { created: fresh.length, skipped: planned.length - fresh.length };
}

/**
 * Takes an open slot for a student. Returns false when somebody else got it first.
 * `heldUntil` set -> a payment hold; omitted -> booked straight away.
 */
export async function claimSlot(slotId: string, studentId: string, opts: { holdUntil?: Date } = {}): Promise<boolean> {
  const [n] = await OneToOneSlot.update(
    { status: opts.holdUntil ? 'held' : 'booked', heldBy: studentId, heldUntil: opts.holdUntil || null } as any,
    { where: { id: slotId, status: 'open' } }
  );
  return (n as number) === 1;
}

/** Puts a booked or held slot back on sale (cancelled, declined, rejected). A slot already in the past is left alone. */
export async function releaseSlot(slotId: string | null | undefined): Promise<void> {
  if (!slotId) return;
  await OneToOneSlot.update(
    { status: 'open', heldBy: null, heldUntil: null, sessionId: null } as any,
    { where: { id: slotId, status: { [Op.in]: ['booked', 'held'] }, startsAt: { [Op.gt]: new Date() } } }
  );
}
