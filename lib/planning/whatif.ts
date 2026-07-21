/**
 * C-lite what-if simulator — pure, client-safe (imported by the /app/plan
 * client component; NO server imports).
 *
 * A tiny month-stepped trajectory so one-off events (a big purchase in year
 * N) are modeled honestly instead of hand-waved into present value. Real
 * (inflation-adjusted) return, monthly compounding, contributions applied
 * monthly. Deliberately NOT a scenario engine: single trajectory, at most a
 * couple of events — the full Phase-C build is gated on this page's usage
 * (specs/financial-planning.md §What-if).
 *
 * Everything here is an ESTIMATE and rendered with that label — projections
 * are informational, never advice (the score-narrative rule).
 */

export interface WhatIfEvent {
  /** Whole years from now (1 = 12 months out). */
  yearOffset:  number;
  /** Positive = money leaving the portfolio (a purchase). */
  amountCents: number;
}

export interface TrajectoryInput {
  startCents:               number;
  monthlyContributionCents: number;
  /** e.g. 0.05 for 5% real. */
  annualRealReturn:         number;
  targetCents:              number;
  events?:                  WhatIfEvent[];
  /** Simulation horizon cap. Default 60 years. */
  maxYears?:                number;
}

export interface TrajectoryPoint {
  yearOffset:   number;
  balanceCents: number;
}

export interface TrajectoryResult {
  /** Yearly balances (index 0 = now) up to target-hit or horizon. */
  points:       TrajectoryPoint[];
  /** Fractional years until the balance first reaches the target; null =
   *  never inside the horizon. */
  yearsToTarget: number | null;
}

export function simulateTrajectory(input: TrajectoryInput): TrajectoryResult {
  const maxYears     = Math.min(Math.max(input.maxYears ?? 60, 1), 100);
  const monthlyRate  = Math.pow(1 + input.annualRealReturn, 1 / 12) - 1;
  const eventsByMonth = new Map<number, number>();
  for (const e of input.events ?? []) {
    const month = Math.round(e.yearOffset * 12);
    if (month >= 0 && month <= maxYears * 12) {
      eventsByMonth.set(month, (eventsByMonth.get(month) ?? 0) + e.amountCents);
    }
  }

  const points: TrajectoryPoint[] = [{ yearOffset: 0, balanceCents: input.startCents }];
  let balance = input.startCents;
  let yearsToTarget: number | null = balance >= input.targetCents ? 0 : null;

  for (let month = 1; month <= maxYears * 12; month++) {
    balance = balance * (1 + monthlyRate) + input.monthlyContributionCents;
    const event = eventsByMonth.get(month);
    if (event) balance -= event;
    if (yearsToTarget == null && balance >= input.targetCents) {
      yearsToTarget = month / 12;
    }
    if (month % 12 === 0) {
      points.push({ yearOffset: month / 12, balanceCents: Math.round(balance) });
      // Keep charting a couple of years past the hit for context, then stop.
      if (yearsToTarget != null && month / 12 >= Math.ceil(yearsToTarget) + 2) break;
    }
  }

  return { points, yearsToTarget };
}
