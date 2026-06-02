/**
 * Goal projection helpers — shared by the list endpoint and the goal-card
 * UI so projection math lives in one place. Pure functions only.
 */

/**
 * Compute a goal's current progress in cents.
 *
 * For account-linked goals (accountId set + the linked account's current
 * balance is known) progress is the BALANCE DELTA since goal creation:
 * `max(0, account_balance - starting_balance)`. That makes transfers into
 * the linked account auto-update the goal without writing manual
 * contribution rows, and avoids double-counting against the user's budget
 * (transfers are excluded from spending aggregates by transferExclusionClause).
 *
 * For goals without a linked account, fall back to the denormalized running
 * total in `goals.current_amount_cents`, which is maintained by the
 * /contribute endpoint.
 *
 * Floor at 0 — if the account balance dips below the starting snapshot
 * (e.g. user spent from the linked savings account), progress shouldn't
 * go negative on the card.
 */
export function resolveGoalCurrentCents(input: {
  accountId:               string | null;
  startingBalanceCents:    number | null;
  accountBalanceCents:     number | null;
  currentAmountCents:      number;
}): number {
  if (input.accountId && input.accountBalanceCents !== null) {
    const start = input.startingBalanceCents ?? 0;
    return Math.max(0, input.accountBalanceCents - start);
  }
  return input.currentAmountCents;
}

export interface GoalProjection {
  /** Months until target_date, or null if unset / already past. */
  monthsRemaining: number | null;
  /** Required monthly contribution to hit target on time. */
  requiredMonthly: number;
  /** Recent average monthly contribution. */
  recentMonthly:   number;
  onTrack:         boolean | null;
  /** Forecast completion ISO date if maintaining recent pace; null if not. */
  forecastDate:    string | null;
}

export function projectGoal(input: {
  targetCents:     number;
  currentCents:    number;
  targetDate:      string | null;
  recentMonthlyCents: number;
}): GoalProjection {
  const remainingCents = Math.max(input.targetCents - input.currentCents, 0);
  let monthsRemaining: number | null = null;
  if (input.targetDate) {
    const target = new Date(input.targetDate);
    const now = new Date();
    const diff = (target.getUTCFullYear() - now.getUTCFullYear()) * 12 +
                 (target.getUTCMonth()    - now.getUTCMonth());
    monthsRemaining = diff > 0 ? diff : 0;
  }

  const requiredMonthly = monthsRemaining && monthsRemaining > 0
    ? Math.ceil(remainingCents / monthsRemaining)
    : remainingCents;

  let onTrack: boolean | null = null;
  let forecastDate: string | null = null;

  if (input.recentMonthlyCents > 0 && remainingCents > 0) {
    const monthsAtPace = remainingCents / input.recentMonthlyCents;
    const forecast = new Date();
    forecast.setUTCMonth(forecast.getUTCMonth() + Math.ceil(monthsAtPace));
    forecastDate = forecast.toISOString().slice(0, 10);
    if (monthsRemaining !== null) {
      onTrack = monthsAtPace <= monthsRemaining;
    }
  } else if (remainingCents === 0) {
    onTrack = true;
  }

  return {
    monthsRemaining,
    requiredMonthly,
    recentMonthly: input.recentMonthlyCents,
    onTrack,
    forecastDate,
  };
}
