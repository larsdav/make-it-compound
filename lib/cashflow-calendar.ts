/**
 * Cashflow calendar — expand recurring bills, paychecks, and planned one-offs
 * into a day-by-day projected balance over a short horizon (default 35 days).
 *
 * This is the daily-granularity sibling of the weekly forecast (lib/forecast +
 * the forecast page): same source data, but placed on calendar days so a user
 * can see "rent hits the 3rd, paycheck the 5th, so the 3rd–4th are tight." The
 * forecast page already fetches bills/income/planned/liquid; this turns them
 * into days without another round-trip.
 *
 * Pure + deterministic (caller pins `today`), integer cents throughout, so it
 * unit-tests cleanly. Placement mirrors the forecast page exactly:
 *   • monthly+ bills/income land on min(typicalDay, lastDayOfMonth), skipping
 *     the current month if already seen;
 *   • sub-monthly income (frequencyDays) steps forward from its last paycheck;
 *   • planned events land on their occursOn date;
 *   • a flat daily slice of the 8-week discretionary average drains each day.
 */

export interface CalendarBillInput {
  merchant:        string;
  icon:            string | null;
  color:           string | null;
  typicalDay:      number;
  frequencyMonths: number;
  anchorMonth:     string; // YYYY-MM
  typicalCents:    number;
  expectedCents:   number | null;
  seenThisMonth:   boolean;
}

export interface CalendarIncomeInput {
  source:          string;
  icon:            string | null;
  color:           string | null;
  typicalDay:      number;
  frequencyMonths: number;
  anchorMonth:     string;
  typicalCents:    number;
  seenThisMonth:   boolean;
  frequencyDays:   number | null;
  lastDate:        string | null; // YYYY-MM-DD
}

export interface CalendarPlannedInput {
  kind:        "expense" | "income";
  label:       string;
  amountCents: number;
  occursOn:    string; // YYYY-MM-DD
}

export interface CashflowCalendarInput {
  today:                  Date;
  horizonDays:            number;
  startBalanceCents:      number;
  bills:                  CalendarBillInput[];
  income:                 CalendarIncomeInput[];
  planned:                CalendarPlannedInput[];
  dailyDiscretionaryCents: number;
  lowBalanceCents:        number;
}

export interface CalendarEvent {
  type:  "bill" | "income" | "planned_expense" | "planned_income";
  label: string;
  icon:  string | null;
  color: string | null;
  cents: number;
}

export interface CalendarDay {
  iso:          string;
  dayOfMonth:   number;
  weekday:      number; // 0=Sun
  isToday:      boolean;
  events:       CalendarEvent[];
  inflowCents:  number;
  outflowCents: number; // includes the daily discretionary slice
  balanceCents: number; // projected end-of-day balance
  low:          boolean;
}

function ymOf(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function isChargeMonth(anchor: string, frequencyMonths: number, ym: string): boolean {
  if (!anchor || frequencyMonths <= 1) return true;
  const [ay, am] = anchor.split("-").map(Number) as [number, number];
  const [ty, tm] = ym.split("-").map(Number) as [number, number];
  const delta = (ty - ay) * 12 + (tm - am);
  if (delta < 0) return false;
  return delta % frequencyMonths === 0;
}

export function buildCashflowCalendar(input: CashflowCalendarInput): CalendarDay[] {
  const t = input.today;
  const startUTC = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  const todayIso = startUTC.toISOString().slice(0, 10);
  const currentYM = ymOf(startUTC);

  const endUTC = new Date(startUTC);
  endUTC.setUTCDate(startUTC.getUTCDate() + input.horizonDays - 1);
  const endIso = endUTC.toISOString().slice(0, 10);

  // Pre-expand sub-monthly income onto concrete dates within the horizon.
  const subMonthlyIncome = new Map<string, { inc: CalendarIncomeInput; dates: Set<string> }>();
  for (const inc of input.income) {
    if (!inc.frequencyDays || inc.frequencyDays <= 0 || !inc.lastDate) continue;
    const [ly, lm, ld] = inc.lastDate.split("-").map(Number) as [number, number, number];
    let cur = Date.UTC(ly, lm - 1, ld);
    const dates = new Set<string>();
    for (let i = 0; i < 90; i++) {
      cur += inc.frequencyDays * 86_400_000;
      const iso = new Date(cur).toISOString().slice(0, 10);
      if (iso > endIso) break;
      if (iso >= todayIso) dates.add(iso);
    }
    subMonthlyIncome.set(`${inc.source}#${inc.typicalCents}`, { inc, dates });
  }

  const days: CalendarDay[] = [];
  let balance = input.startBalanceCents;

  for (let i = 0; i < input.horizonDays; i++) {
    const d = new Date(startUTC);
    d.setUTCDate(startUTC.getUTCDate() + i);
    const iso = d.toISOString().slice(0, 10);
    const ym = ymOf(d);
    const dom = d.getUTCDate();
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    const events: CalendarEvent[] = [];

    // Bills (monthly+) on their day-of-month.
    for (const b of input.bills) {
      if (!isChargeMonth(b.anchorMonth, b.frequencyMonths, ym)) continue;
      if (Math.min(b.typicalDay, lastDay) !== dom) continue;
      if (ym === currentYM && b.seenThisMonth) continue;
      events.push({
        type: "bill",
        label: b.merchant,
        icon: b.icon,
        color: b.color,
        cents: b.expectedCents ?? b.typicalCents,
      });
    }

    // Income — sub-monthly by date, monthly+ by day-of-month.
    for (const inc of input.income) {
      const key = `${inc.source}#${inc.typicalCents}`;
      const sub = subMonthlyIncome.get(key);
      if (sub && sub.inc === inc) {
        if (sub.dates.has(iso)) {
          events.push({ type: "income", label: inc.source, icon: inc.icon, color: inc.color, cents: inc.typicalCents });
        }
        continue;
      }
      if (!isChargeMonth(inc.anchorMonth, inc.frequencyMonths, ym)) continue;
      if (Math.min(inc.typicalDay, lastDay) !== dom) continue;
      if (ym === currentYM && inc.seenThisMonth) continue;
      events.push({ type: "income", label: inc.source, icon: inc.icon, color: inc.color, cents: inc.typicalCents });
    }

    // Planned one-offs (and monthly expansions already flattened by caller).
    for (const p of input.planned) {
      if (p.occursOn !== iso) continue;
      events.push({
        type: p.kind === "income" ? "planned_income" : "planned_expense",
        label: p.label,
        icon: null,
        color: null,
        cents: p.amountCents,
      });
    }

    const inflow =
      events.filter((e) => e.type === "income" || e.type === "planned_income").reduce((s, e) => s + e.cents, 0);
    const billOut =
      events.filter((e) => e.type === "bill" || e.type === "planned_expense").reduce((s, e) => s + e.cents, 0);
    const outflow = billOut + Math.max(0, input.dailyDiscretionaryCents);

    balance += inflow - outflow;

    days.push({
      iso,
      dayOfMonth: dom,
      weekday: d.getUTCDay(),
      isToday: iso === todayIso,
      events,
      inflowCents: inflow,
      outflowCents: outflow,
      balanceCents: balance,
      low: balance < input.lowBalanceCents,
    });
  }

  return days;
}
