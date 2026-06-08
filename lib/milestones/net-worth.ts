/**
 * Net-worth milestone detector — pure, deterministic, no input/output.
 *
 * The dashboard already computes the household's current net worth and loads
 * the last 24 monthly `net_worth_snapshots` rows. Rather than add a new query
 * or table, this module derives a celebration moment from those two values:
 *
 *   1. Round-number ladder — the highest fixed threshold the user has newly
 *      crossed since their previous snapshot ($1k, $5k, $10k, $25k, $50k,
 *      $100k, then every additional $100k).
 *   2. All-time high — net worth strictly above every prior snapshot's value.
 *
 * A crossed ladder threshold outranks a bare all-time high (hitting $50k is a
 * bigger moment than merely edging past last month). When net worth crosses a
 * ladder rung the result reports that rung; otherwise, if it's a fresh peak,
 * it reports the all-time high.
 *
 * Dismissal is per-milestone and lives in KV (see the dashboard banner +
 * /api/milestones/net-worth), mirroring the Win-of-the-Week banner — no schema
 * change. The milestone `key` is the stable dedup id: the crossed amount in
 * cents for a ladder rung, or `ath` for an all-time high.
 */

/** Fixed ladder rungs in cents, ascending. Beyond the last fixed rung the
 *  ladder continues at every additional $100,000. */
const FIXED_LADDER_CENTS = [
  1_000_00, 5_000_00, 10_000_00, 25_000_00, 50_000_00, 100_000_00,
];
const LADDER_STEP_ABOVE_TOP_CENTS = 100_000_00;

export type NetWorthMilestoneKind = "ladder" | "all_time_high";

export interface NetWorthMilestone {
  kind:        NetWorthMilestoneKind;
  /** Stable dedup id used as the KV dismiss key suffix. */
  key:         string;
  /** The celebrated net-worth figure in cents (the rung crossed, or the new peak). */
  amountCents: number;
  title:       string;
  narrative:   string;
}

/** Build the full ascending ladder of thresholds up to (and including the
 *  first rung at/above) `ceilingCents`. Pure helper, exported for testing. */
export function ladderThresholdsUpTo(ceilingCents: number): number[] {
  const rungs = [...FIXED_LADDER_CENTS];
  let next = FIXED_LADDER_CENTS[FIXED_LADDER_CENTS.length - 1]! + LADDER_STEP_ABOVE_TOP_CENTS;
  while (next <= ceilingCents) {
    rungs.push(next);
    next += LADDER_STEP_ABOVE_TOP_CENTS;
  }
  return rungs;
}

function fmtUsdRound(cents: number): string {
  const dollars = Math.round(cents / 100);
  if (dollars >= 1_000_000 && dollars % 1_000_000 === 0) return `$${dollars / 1_000_000}M`;
  if (dollars >= 1_000 && dollars % 1_000 === 0) return `$${(dollars / 1_000).toLocaleString()}k`;
  return `$${dollars.toLocaleString()}`;
}

/**
 * Detect a celebration-worthy net-worth milestone.
 *
 * @param currentCents  This month's net worth (assets − debts), in cents.
 * @param priorPeakCents  The highest net worth across all PRIOR snapshots
 *   (exclude the current month's own snapshot). Pass 0 if no history.
 * @param prevCents  The immediately-preceding snapshot's net worth, used to
 *   decide which ladder rungs are *newly* crossed. Pass 0 if no history.
 *
 * Returns the single highest-value milestone, or null when nothing qualifies
 * (net worth ≤ 0, no new rung crossed, and not a fresh all-time high).
 */
export function detectNetWorthMilestone(
  currentCents:   number,
  priorPeakCents: number,
  prevCents:      number,
): NetWorthMilestone | null {
  if (currentCents <= 0) return null;

  // Highest ladder rung crossed since the previous snapshot: a rung counts as
  // "newly crossed" when prev was below it and current is at/above it.
  const rungs = ladderThresholdsUpTo(currentCents);
  let crossed = 0;
  for (const rung of rungs) {
    if (prevCents < rung && currentCents >= rung) crossed = rung;
  }

  if (crossed > 0) {
    return {
      kind:        "ladder",
      key:         String(crossed),
      amountCents: crossed,
      title:       `You crossed ${fmtUsdRound(crossed)} net worth`,
      narrative:   `Your net worth just passed ${fmtUsdRound(crossed)}. Every dollar you keep compounds from here — this is the milestone you'll look back on.`,
    };
  }

  // No new rung — celebrate a strict all-time high (beats every prior snapshot).
  if (currentCents > priorPeakCents && priorPeakCents > 0) {
    return {
      kind:        "all_time_high",
      key:         "ath",
      amountCents: currentCents,
      title:       "New all-time high net worth",
      narrative:   `At ${fmtUsdRound(currentCents)}, your net worth is the highest it's ever been. You're moving in the right direction — keep it compounding.`,
    };
  }

  return null;
}
