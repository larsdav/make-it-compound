/**
 * 50/30/20 percentage math — INTEGER percentages that always sum to exactly
 * 100 (CLAUDE.md rule: no float arithmetic at the API boundary; normalize
 * before persisting). Shared by the onboarding sliders (web + future mobile)
 * and unit-tested directly.
 */

import { FIFTY_THIRTY_TWENTY_BUCKETS, type FiftyThirtyTwentyBucket } from "@/lib/budget-methods/types";

export type BucketPercentages = Record<FiftyThirtyTwentyBucket, number>;

/**
 * Move `changed` to `value` and spread the remainder across the other two
 * buckets proportionally to their current weights. Integers in, integers
 * out, sum exactly 100 (the second "other" absorbs the rounding remainder,
 * clamped so no bucket goes negative).
 */
export function redistributePercentages(
  prev: BucketPercentages,
  changed: FiftyThirtyTwentyBucket,
  value: number,
): BucketPercentages {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const others = FIFTY_THIRTY_TWENTY_BUCKETS.filter((b) => b !== changed) as [FiftyThirtyTwentyBucket, FiftyThirtyTwentyBucket];
  const rest = 100 - v;
  const prevRest = prev[others[0]] + prev[others[1]];
  const first = prevRest > 0
    ? Math.round((rest * prev[others[0]]) / prevRest)
    : Math.round(rest / 2);
  const next: BucketPercentages = { ...prev, [changed]: v };
  next[others[0]] = Math.max(0, Math.min(rest, first));
  next[others[1]] = rest - next[others[0]];
  return next;
}

export function percentagesSumTo100(p: BucketPercentages): boolean {
  return (
    FIFTY_THIRTY_TWENTY_BUCKETS.every((b) => Number.isInteger(p[b]) && p[b] >= 0 && p[b] <= 100) &&
    p.needs + p.wants + p.savings === 100
  );
}
