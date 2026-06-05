/**
 * Unit tests for nextBillOccurrence — the bill-reminder date projector in
 * src/workers/fanout.ts. Regression coverage for the two bugs the old
 * `typicalDay >= today && typicalDay <= today+3 && frequencyMonths === 1`
 * filter had:
 *   1. Month-end wraparound: a bill due on the 1st/2nd was skipped when the
 *      reminder ran on the 30th/31st (cutoff never wrapped past month-end).
 *   2. Non-monthly cadences (weekly/biweekly/quarterly/annual) got NO reminder.
 */

import { nextBillOccurrence } from "@/src/workers/fanout";
import type { RecurringBill } from "@/lib/recurring";

function bill(overrides: Partial<RecurringBill>): RecurringBill {
  return {
    merchant: "Acme", icon: "", color: "", category: "Utilities",
    typicalCents: 5000, typicalDay: 15, seenThisMonth: false,
    monthlyFrequency: 1, frequencyMonths: 1, frequencyDays: null,
    anchorMonth: "2026-01", lastDate: "2026-01-15", stale: false,
    priceChange: null, categorySuggestsRecurring: false,
    expectedCents: null, tolerancePct: null, amountOutOfBand: false,
    merchantEntityId: null, plaidStatus: null,
    ...overrides,
  };
}

describe("nextBillOccurrence", () => {
  it("monthly: returns this month's day when still upcoming", () => {
    expect(nextBillOccurrence(bill({ typicalDay: 20 }), "2026-06-18")).toBe("2026-06-20");
  });

  it("monthly: rolls to next month once the day has passed", () => {
    expect(nextBillOccurrence(bill({ typicalDay: 5 }), "2026-06-18")).toBe("2026-07-05");
  });

  // BUG #1 — month-end wraparound. Run on May 30, a bill due on the 1st must
  // project to June 1 (the old filter required typicalDay >= 30, so day-1 bills
  // were never reminded near month-end).
  it("wraps past month-end for a bill due early next month", () => {
    expect(nextBillOccurrence(bill({ typicalDay: 1 }), "2026-05-30")).toBe("2026-06-01");
  });

  it("clamps typicalDay 31 to the month's real last day (Feb)", () => {
    // anchor month is Jan so February is an aligned monthly occurrence.
    expect(nextBillOccurrence(bill({ typicalDay: 31 }), "2026-02-01")).toBe("2026-02-28");
  });

  // BUG #2 — non-monthly cadences.
  it("weekly (frequencyDays=7): steps forward from lastDate to the next due", () => {
    const b = bill({ frequencyDays: 7, frequencyMonths: 0, lastDate: "2026-06-01" });
    // From 2026-06-01 by 7-day steps, first occurrence >= 2026-06-16 is 06-22.
    expect(nextBillOccurrence(b, "2026-06-16")).toBe("2026-06-22");
  });

  it("quarterly (frequencyMonths=3): only fires on aligned months", () => {
    // anchor Jan, quarterly → due Jan, Apr, Jul, Oct. On 2026-06-18 the next is Jul 15.
    const b = bill({ frequencyMonths: 3, typicalDay: 15, anchorMonth: "2026-01" });
    expect(nextBillOccurrence(b, "2026-06-18")).toBe("2026-07-15");
  });

  it("annual (frequencyMonths=12): projects to the anchor month next year", () => {
    const b = bill({ frequencyMonths: 12, typicalDay: 10, anchorMonth: "2026-03", lastDate: "2026-03-10" });
    expect(nextBillOccurrence(b, "2026-06-18")).toBe("2027-03-10");
  });

  it("returns null for a stale bill (presumed cancelled)", () => {
    expect(nextBillOccurrence(bill({ stale: true }), "2026-06-18")).toBeNull();
  });
});
