/**
 * "Still due this month" — upcoming committed money for the budget page (Spec 4).
 *
 * Early in the month, Ready-to-Assign can look flush even though rent, insurance,
 * and other recurring charges haven't landed yet. This engine sums the money the
 * user is already committed to for the rest of the month so the budget page can
 * surface it as an informational "still due" line.
 *
 * It is deliberately INFORMATIONAL — it does NOT reduce the give-every-dollar
 * Ready-to-Assign figure. A recurring bill (rent) is usually also a budgeted
 * category, so subtracting it from income-minus-budgeted would double-count the
 * same dollars. Surfacing it as a heads-up avoids that trap while still telling
 * the user "don't assign the last $400 — $1,200 of bills is coming."
 *
 * Two sources, both already de-duped against landed spend by their producers:
 *   • Recurring bills — `getRecurringForUser` only returns merchants NOT yet
 *     charged this calendar month, so they can't already be in this month's
 *     spend total.
 *   • Planned cash-flow events — explicit user-entered future obligations. We
 *     count only `expense` events dated from today through month-end, so a
 *     planned event earlier in the month (which has likely already posted as a
 *     real transaction) is never reserved on top of its landed row.
 *
 * Pure + side-effect-free so it unit-tests without a DB.
 */

export interface UpcomingBill {
  /** Typical charge amount in cents (always positive). */
  typicalCents: number;
  /** Merchant label, for the "(rent, insurance…)" hint. */
  merchant?: string;
}

export interface UpcomingPlannedEvent {
  kind: "expense" | "income";
  /** Positive cents. */
  amountCents: number;
  /** YYYY-MM-DD. */
  occursOn: string;
}

export interface UpcomingReserved {
  /** Recurring bills + planned expenses still due this month (cents). */
  totalCents: number;
  /** Recurring-bill portion (cents). */
  billsCents: number;
  /** Planned-expense portion (cents). */
  plannedCents: number;
  /** Up to a few labels for the UI hint, biggest first. */
  labels: string[];
}

export function computeUpcomingReserved(input: {
  bills: UpcomingBill[];
  plannedEvents: UpcomingPlannedEvent[];
  /** Inclusive lower bound — YYYY-MM-DD, normally today. */
  fromIso: string;
  /** Inclusive upper bound — YYYY-MM-DD, normally month-end. */
  toIso: string;
}): UpcomingReserved {
  const { bills, plannedEvents, fromIso, toIso } = input;

  const billsCents = bills.reduce((s, b) => s + Math.max(0, b.typicalCents), 0);

  const plannedCents = plannedEvents
    .filter((e) => e.kind === "expense" && e.occursOn >= fromIso && e.occursOn <= toIso)
    .reduce((s, e) => s + Math.max(0, e.amountCents), 0);

  // Labels: biggest bills first (most recognizable), capped at 3.
  const labels = [...bills]
    .filter((b) => b.merchant && b.typicalCents > 0)
    .sort((a, b) => b.typicalCents - a.typicalCents)
    .slice(0, 3)
    .map((b) => b.merchant!);

  return {
    totalCents: billsCents + plannedCents,
    billsCents,
    plannedCents,
    labels,
  };
}
