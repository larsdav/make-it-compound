/**
 * Goal projection helpers — shared by the list endpoint and the goal-card
 * UI so projection math lives in one place. Pure functions only.
 */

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
