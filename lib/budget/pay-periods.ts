/**
 * Pay-period engine (Spec 3, Tier A) — a pure overlay on top of the monthly
 * budget model.
 *
 * A user's `pay_schedules` row describes how they get paid; this module turns
 * that into concrete pay-period boundaries and a per-period expected income, so
 * the budget page can answer "what does THIS paycheck need to cover?" without
 * touching the month-keyed `budgets` table.
 *
 * All date math is UTC + YYYY-MM-DD strings (no Date locale traps). Pure and
 * side-effect-free — unit-tested without a DB.
 */

export type PayFrequency = "weekly" | "biweekly" | "semimonthly" | "monthly";

export interface PaySchedule {
  frequency: PayFrequency;
  /** A real recent payday, YYYY-MM-DD — the projection anchor. */
  anchorDate: string;
  /** Expected take-home per paycheck (cents), or null when unknown. */
  amountCents: number | null;
}

export interface PayPeriod {
  /** Inclusive period start (a payday), YYYY-MM-DD. */
  startIso: string;
  /** Inclusive period end (day before the next payday), YYYY-MM-DD. */
  endIso: string;
}

const MS_DAY = 86_400_000;

function toUtcMs(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}
function toIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
function addDays(iso: string, n: number): string {
  return toIso(toUtcMs(iso) + n * MS_DAY);
}
function dayDiff(aIso: string, bIso: string): number {
  return Math.round((toUtcMs(aIso) - toUtcMs(bIso)) / MS_DAY);
}
function ymd(y: number, m1: number, d: number): string {
  return `${y}-${String(m1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function lastDayOfMonth(y: number, m1: number): number {
  return new Date(Date.UTC(y, m1, 0)).getUTCDate();
}

/**
 * The pay period containing `refIso`. For weekly/biweekly the window is a
 * 7/14-day block stepped from the anchor (works for dates before the anchor
 * too). Semi-monthly splits the calendar month at the 15th; monthly is the
 * whole calendar month.
 */
export function currentPayPeriod(schedule: PaySchedule, refIso: string): PayPeriod {
  const [y, m] = refIso.split("-").map(Number) as [number, number];
  const day = Number(refIso.slice(8, 10));

  switch (schedule.frequency) {
    case "weekly":
    case "biweekly": {
      const step = schedule.frequency === "weekly" ? 7 : 14;
      const k = Math.floor(dayDiff(refIso, schedule.anchorDate) / step);
      const startIso = addDays(schedule.anchorDate, k * step);
      return { startIso, endIso: addDays(startIso, step - 1) };
    }
    case "semimonthly": {
      if (day <= 15) return { startIso: ymd(y, m, 1), endIso: ymd(y, m, 15) };
      return { startIso: ymd(y, m, 16), endIso: ymd(y, m, lastDayOfMonth(y, m)) };
    }
    case "monthly":
    default:
      return { startIso: ymd(y, m, 1), endIso: ymd(y, m, lastDayOfMonth(y, m)) };
  }
}

/** The next payday (start of the period after the one containing `refIso`). */
export function nextPayDateIso(schedule: PaySchedule, refIso: string): string {
  const period = currentPayPeriod(schedule, refIso);
  switch (schedule.frequency) {
    case "weekly":
      return addDays(period.startIso, 7);
    case "biweekly":
      return addDays(period.startIso, 14);
    case "semimonthly": {
      const [y, m] = refIso.split("-").map(Number) as [number, number];
      const day = Number(refIso.slice(8, 10));
      if (day <= 15) return ymd(y, m, 16);
      return m === 12 ? ymd(y + 1, 1, 1) : ymd(y, m + 1, 1);
    }
    case "monthly":
    default: {
      const [y, m] = refIso.split("-").map(Number) as [number, number];
      return m === 12 ? ymd(y + 1, 1, 1) : ymd(y, m + 1, 1);
    }
  }
}

/**
 * Expected take-home for a single pay period. Prefers the user's explicit
 * per-check amount; otherwise derives it from the month's expected income using
 * the average number of periods per month for the cadence (12 paychecks/year ÷
 * 52 or 26 weeks, etc.).
 */
export function expectedPeriodIncomeCents(
  schedule: PaySchedule,
  monthlyExpectedCents: number,
): number {
  if (schedule.amountCents != null && schedule.amountCents > 0) return schedule.amountCents;
  switch (schedule.frequency) {
    case "weekly":
      return Math.round((monthlyExpectedCents * 12) / 52);
    case "biweekly":
      return Math.round((monthlyExpectedCents * 12) / 26);
    case "semimonthly":
      return Math.round(monthlyExpectedCents / 2);
    case "monthly":
    default:
      return monthlyExpectedCents;
  }
}

/** Days remaining in the period that contains `refIso`, inclusive of today. */
export function daysLeftInPeriod(schedule: PaySchedule, refIso: string): number {
  const { endIso } = currentPayPeriod(schedule, refIso);
  return Math.max(1, dayDiff(endIso, refIso) + 1);
}
