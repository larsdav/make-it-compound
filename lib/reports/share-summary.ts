/**
 * Build the shareable text summary of a monthly report — the caption that
 * accompanies the visual snapshot card when a user taps Share (Web Share API)
 * or Copy. Pure + testable so the wording can't silently drift and is covered
 * by a unit test.
 *
 * Deliberately privacy-light by default: it leads with the savings rate and a
 * win rather than raw balances, so a casual share doesn't leak exact income.
 * The caller passes only the fields it wants to include.
 */

export interface ShareSummaryInput {
  label:            string;            // e.g. "May 2026"
  totalSavedCents:  number;
  totalIncomeCents: number;
  safeToSpendCents: number | null;
  biggestWinTitle:  string | null;
}

function usdRound(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString()}`;
}

/** Savings rate as a whole percent, or null when income is 0. */
export function savingsRatePct(savedCents: number, incomeCents: number): number | null {
  if (incomeCents <= 0) return null;
  return Math.round((savedCents / incomeCents) * 100);
}

export function buildShareSummary(input: ShareSummaryInput): string {
  const parts: string[] = [`My ${input.label} money snapshot 📊`];

  const rate = savingsRatePct(input.totalSavedCents, input.totalIncomeCents);
  if (rate !== null) {
    parts.push(`Saved ${usdRound(input.totalSavedCents)} — a ${rate}% savings rate.`);
  } else if (input.totalSavedCents > 0) {
    parts.push(`Saved ${usdRound(input.totalSavedCents)} this month.`);
  }

  if (input.biggestWinTitle) {
    parts.push(`🏆 ${input.biggestWinTitle}`);
  }

  if (input.safeToSpendCents !== null) {
    parts.push(`${usdRound(input.safeToSpendCents)} safe to spend this month.`);
  }

  parts.push(`Tracked with Make It Compound.`);
  return parts.join("\n");
}
