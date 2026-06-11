/**
 * Recurring-bill cadence math shared with the web bills page
 * (app/(app)/app/bills/page.tsx — keep the two in lockstep). The web page
 * projects every occurrence a bill produces inside a month; the mobile
 * bills screen uses these helpers so its "this month" total can't drift
 * from the web calendar's.
 */

/** The cadence fields of a recurring bill (subset of lib/recurring's
 *  RecurringBill that the /api/bills wire shape carries). */
export interface BillCadence {
  typicalCents: number;
  /** User-pinned expected amount — wins over the detected average. */
  expectedCents?: number | null;
  typicalDay: number;
  /** Cadence in months (1 = monthly, 3 = quarterly). 0 when
   *  `frequencyDays` is set — prefer that field then. */
  frequencyMonths: number;
  /** Sub-monthly cadence in days (7 = weekly, 14 = biweekly); null for monthly+. */
  frequencyDays: number | null;
  /** "YYYY-MM-DD" of the most recent observed charge — the projection anchor. */
  lastDate?: string | null;
  /** "YYYY-MM" of the most recent charge month — the quarterly/annual anchor. */
  anchorMonth?: string | null;
}

/** Days in a "YYYY-MM" month. */
export function daysInMonth(ym: string): number {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Months between two YYYY-MM strings. Returns b - a (signed). */
function monthDiff(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
}

/**
 * For sub-monthly bills (frequencyDays set), project every occurrence that
 * falls within the given month. Uses lastDate as the anchor and steps forward
 * or backward by frequencyDays to find all hits in [1, daysInMonth].
 *
 * Returns an array of day-of-month numbers (1-based), deduplicated and sorted.
 */
export function projectSubMonthlyDays(
  lastDate: string,
  frequencyDays: number,
  yr: number,
  mo: number,
  monthDays: number,
): number[] {
  // Parse anchor as UTC to avoid local-timezone drift.
  const anchorMs = new Date(lastDate + "T00:00:00Z").getTime();
  const monthStartMs = Date.UTC(yr, mo - 1, 1);
  const monthEndMs = Date.UTC(yr, mo - 1, monthDays);
  const freqMs = frequencyDays * 86_400_000;

  // Find the nearest occurrence at or before monthStartMs, then walk forward.
  const stepsToStart = Math.floor((monthStartMs - anchorMs) / freqMs);
  // Start one step before to avoid off-by-one when the anchor is inside the month.
  let cur = anchorMs + (stepsToStart - 1) * freqMs;

  const days = new Set<number>();
  for (let i = 0; i < 60; i++) {
    if (cur > monthEndMs) break;
    if (cur >= monthStartMs) days.add(new Date(cur).getUTCDate());
    cur += freqMs;
  }
  return Array.from(days).sort((a, b) => a - b);
}

/**
 * Does this bill produce a charge in the given month (YYYY-MM)?
 *
 * Monthly cadence (freqMonths=1) → always yes.
 * Quarterly/annual (>1)         → only when (monthDiff from anchor) % freq === 0.
 * Sub-monthly (days set)        → always yes.
 *
 * Bills without an anchorMonth fall back to "yes" so they aren't silently
 * dropped — same rule as the web page.
 */
export function billHitsMonth(bill: BillCadence, ym: string): boolean {
  if (bill.frequencyDays && bill.frequencyDays > 0) return true;
  const freq = bill.frequencyMonths > 0 ? bill.frequencyMonths : 1;
  if (freq === 1) return true;
  if (!bill.anchorMonth) return true;
  const diff = monthDiff(bill.anchorMonth, ym);
  if (diff < 0) return false;
  return diff % freq === 0;
}

/**
 * Every day-of-month this bill charges in the given month. Sub-monthly bills
 * expand to each projected occurrence (weekly ≈ 4–5 days); monthly+ bills
 * yield one day when their cadence hits the month, none otherwise.
 */
export function billOccurrenceDays(bill: BillCadence, ym: string): number[] {
  const monthDays = daysInMonth(ym);
  if (bill.frequencyDays && bill.frequencyDays > 0 && bill.lastDate) {
    const projected = projectSubMonthlyDays(
      bill.lastDate,
      bill.frequencyDays,
      Number(ym.slice(0, 4)),
      Number(ym.slice(5, 7)),
      monthDays,
    );
    // If projection returns nothing (shouldn't happen), fall back to typicalDay.
    return projected.length > 0 ? projected : [Math.min(bill.typicalDay, monthDays)];
  }
  if (!billHitsMonth(bill, ym)) return [];
  return [Math.min(bill.typicalDay, monthDays)];
}

/** Per-charge amount: a user-pinned expected amount wins over the average. */
export function billChargeCents(bill: BillCadence): number {
  return bill.expectedCents ?? bill.typicalCents;
}

/**
 * Total the month's projected charges across all bills — the same number the
 * web bills calendar shows as the month total (weekly bills counted per
 * occurrence; quarterly bills only in months their cadence hits).
 */
export function billsMonthTotalCents(bills: readonly BillCadence[], ym: string): number {
  return bills.reduce(
    (sum, b) => sum + billOccurrenceDays(b, ym).length * billChargeCents(b),
    0,
  );
}
