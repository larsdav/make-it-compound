/**
 * Round-up savings calculator — the gamified "weekly win" surface.
 *
 * For each spending transaction, compute the cents needed to round the
 * amount up to the next whole dollar. Sum those over the last 7 days
 * to show the user "if you'd rounded up everything this week, you'd
 * have saved $X — apply to a goal?"
 *
 * The actual money movement does NOT happen — we have no banking ops.
 * The "apply" action just records a savings_goal_contributions row on
 * the chosen goal, which is what the user wants in practice: it lets
 * them gamify saving without changing how their bank works.
 *
 * Excludes:
 *   - income transactions (negative amount_cents)
 *   - transactions whose category is a transfer/interest system category
 *     (caller pre-filters via the existing transferExclusionClause)
 *   - amounts that are already whole dollars (roundup would be 0)
 */

export interface RoundupTxn {
  amount_cents: number;
  date:         string; // YYYY-MM-DD
}

export interface RoundupResult {
  /** Total round-up amount over the input window (cents). */
  totalCents:   number;
  /** Count of contributing transactions. */
  txnCount:     number;
  /** Earliest date in the input range, for display ("since May 18"). */
  windowStart:  string | null;
}

/** Round one cents amount up to the next whole dollar. Returns the diff. */
export function roundupDelta(amountCents: number): number {
  if (amountCents <= 0) return 0;
  const remainder = amountCents % 100;
  return remainder === 0 ? 0 : 100 - remainder;
}

export function computeWeeklyRoundup(txns: RoundupTxn[]): RoundupResult {
  let total = 0;
  let count = 0;
  let earliest: string | null = null;
  for (const t of txns) {
    if (t.amount_cents <= 0) continue;          // skip income/refunds
    const delta = roundupDelta(t.amount_cents);
    if (delta === 0) continue;
    total += delta;
    count++;
    if (!earliest || t.date < earliest) earliest = t.date;
  }
  return { totalCents: total, txnCount: count, windowStart: earliest };
}
