/**
 * Subscription "creep" — how the recurring monthly-equivalent cost has changed
 * over a trailing window. The subscriptions page already shows the *current*
 * monthly total and per-charge price hikes; this answers the visceral question
 * "is my total recurring spend quietly climbing?" by comparing today's total to
 * the same set of subscriptions priced as they were ~N months ago.
 *
 * Pure + testable. The page feeds it the already-loaded data — the live
 * subscription list (with its monthly-equivalent cost) and the per-merchant
 * historical charge amount derived from the 6-month transaction window the page
 * ALREADY scans for candidate detection. No new query, no new table.
 *
 * Baseline rule: for each currently-tracked, non-stale subscription, use its
 * charge amount closest to the baseline month (if one was observed in/around
 * that month) to compute a prior monthly-equivalent; subscriptions with no
 * charge that far back contribute 0 to the baseline (they're genuinely new
 * spend — that IS creep). The delta is current − baseline.
 */

/** A subscription's monthly-equivalent cost now + an optional prior charge. */
export interface SubscriptionCreepInput {
  merchant:             string;
  /** Current monthly-equivalent cost in cents (page's monthlyEquivalentCents). */
  currentMonthlyCents:  number;
  /** Monthly-equivalent cost ~N months ago, in cents, or null if this
   *  subscription wasn't observed that far back (treated as new spend). */
  baselineMonthlyCents: number | null;
}

export interface SubscriptionCreep {
  currentTotalCents:  number;
  baselineTotalCents: number;
  /** currentTotal − baselineTotal. Positive = costs crept up. */
  deltaCents:         number;
  /** Percent change vs baseline. null when baseline is 0 (can't divide). */
  pctChange:          number | null;
  /** How many subscriptions are new since the baseline (no prior charge). */
  newCount:           number;
  /** How many existing subscriptions cost more now than at the baseline. */
  increasedCount:     number;
}

/**
 * Compute the creep summary. Returns null when there's nothing meaningful to
 * show — no subscriptions, or the delta is below `minDeltaCents` (so we don't
 * nag about a $0.40 drift). The caller decides whether a positive delta is
 * worth a banner.
 */
export function computeSubscriptionCreep(
  subs:          SubscriptionCreepInput[],
  minDeltaCents = 100,
): SubscriptionCreep | null {
  if (subs.length === 0) return null;

  let currentTotal = 0;
  let baselineTotal = 0;
  let newCount = 0;
  let increasedCount = 0;

  for (const s of subs) {
    currentTotal += s.currentMonthlyCents;
    if (s.baselineMonthlyCents === null) {
      newCount++;
      continue;
    }
    baselineTotal += s.baselineMonthlyCents;
    if (s.currentMonthlyCents > s.baselineMonthlyCents) increasedCount++;
  }

  const deltaCents = currentTotal - baselineTotal;
  if (Math.abs(deltaCents) < minDeltaCents) return null;

  const pctChange = baselineTotal > 0
    ? (deltaCents / baselineTotal) * 100
    : null;

  return { currentTotalCents: currentTotal, baselineTotalCents: baselineTotal, deltaCents, pctChange, newCount, increasedCount };
}
