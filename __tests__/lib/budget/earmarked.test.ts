/**
 * Tests for the earmarked / discretionary helpers.
 *
 * These are pure functions — no env mock. They're the budget-side rollup
 * that prevents "safe to spend" from treating committed-to-goals money as
 * discretionary cash.
 */

import {
  computeEarmarked,
  computeDiscretionary,
  type GoalInput,
} from "@/lib/budget/earmarked";

function inSixMonths(): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 6);
  return d.toISOString().slice(0, 10);
}

function inTwoMonths(): string {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 2);
  return d.toISOString().slice(0, 10);
}

function goal(partial: Partial<GoalInput>): GoalInput {
  return {
    id:                 "g1",
    name:               "Emergency Fund",
    type:               "emergency_fund",
    targetAmountCents:  1_000_000,   // $10,000
    currentAmountCents: 500_000,     // $5,000 — halfway
    targetDate:         inSixMonths(),
    ...partial,
  };
}

describe("computeEarmarked", () => {
  it("returns zero for an empty list", () => {
    const r = computeEarmarked([]);
    expect(r.totalMonthlyCents).toBe(0);
    expect(r.perGoal).toEqual([]);
    expect(r.underfundedCount).toBe(0);
  });

  it("derives required monthly from remaining / months-to-target", () => {
    // $5k remaining, 6 months → ~$833/mo (ceil 500000/6)
    const r = computeEarmarked([goal({})]);
    expect(r.perGoal).toHaveLength(1);
    expect(r.perGoal[0]!.monthlyCents).toBeGreaterThanOrEqual(83_333);
    expect(r.perGoal[0]!.monthlyCents).toBeLessThanOrEqual(83_334);
    expect(r.totalMonthlyCents).toBe(r.perGoal[0]!.monthlyCents);
  });

  it("sums across multiple active goals", () => {
    const r = computeEarmarked([
      goal({ id: "a", currentAmountCents: 0, targetAmountCents: 600_000 }),  // $6k / 6mo = $1000/mo
      goal({ id: "b", currentAmountCents: 0, targetAmountCents: 120_000 }),  // $1.2k / 6mo = $200/mo
    ]);
    expect(r.totalMonthlyCents).toBe(100_000 + 20_000);
  });

  it("ignores goals with no target_date (no implicit commitment)", () => {
    const r = computeEarmarked([goal({ targetDate: null })]);
    expect(r.perGoal[0]!.monthlyCents).toBe(0);
    expect(r.totalMonthlyCents).toBe(0);
  });

  it("ignores already-completed goals (remaining = 0 → monthly = 0)", () => {
    const r = computeEarmarked([
      goal({ currentAmountCents: 1_000_000 }),  // currentAmount === target
    ]);
    expect(r.perGoal[0]!.monthlyCents).toBe(0);
    expect(r.perGoal[0]!.remainingCents).toBe(0);
  });

  it("spikes monthly commitment after a drawdown — the emergency-fund replenishment case", () => {
    // EF target $10k, was at $9.5k, just drawn down by $5k. 4 months left.
    // Required monthly to refill on time = ($10k - $4.5k) / 4 = $1375/mo.
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() + 4);
    const fourMonths = d.toISOString().slice(0, 10);
    const r = computeEarmarked([goal({
      targetAmountCents:  1_000_000,
      currentAmountCents: 450_000,
      targetDate:         fourMonths,
    })]);
    // ceil(550000/4) = 137500
    expect(r.perGoal[0]!.monthlyCents).toBe(137_500);
  });

  it("flags underfunded when remaining > 0 and ≤ 3 months to deadline", () => {
    const r = computeEarmarked([goal({ targetDate: inTwoMonths() })]);
    expect(r.perGoal[0]!.underfunded).toBe(true);
    expect(r.underfundedCount).toBe(1);
  });

  it("does NOT flag underfunded when there's plenty of runway", () => {
    const r = computeEarmarked([goal({ targetDate: inSixMonths() })]);
    expect(r.perGoal[0]!.underfunded).toBe(false);
    expect(r.underfundedCount).toBe(0);
  });
});

describe("computeDiscretionary", () => {
  it("returns income − budgeted − earmarked when nothing is overspent", () => {
    const r = computeDiscretionary({
      incomeCents:    500_000,   // $5,000
      budgetedCents:  300_000,   // $3,000 budgeted across categories
      earmarkedCents:  80_000,   // $800/mo to goals
      spentCents:     200_000,   // $2,000 actual spend (within budget)
    });
    expect(r.committedCents).toBe(380_000);
    expect(r.discretionaryCents).toBe(120_000);  // $1,200 truly free
  });

  it("adds overspend to committed (money is gone, can't double-count it as discretionary)", () => {
    const r = computeDiscretionary({
      incomeCents:    500_000,
      budgetedCents:  300_000,
      earmarkedCents:  80_000,
      spentCents:     350_000,   // $500 over budget
    });
    expect(r.committedCents).toBe(380_000 + 50_000);
    expect(r.discretionaryCents).toBe(70_000);
  });

  it("clamps discretionary at zero when fully committed (and beyond)", () => {
    const r = computeDiscretionary({
      incomeCents:    500_000,
      budgetedCents:  400_000,
      earmarkedCents: 200_000,
      spentCents:     350_000,
    });
    expect(r.discretionaryCents).toBe(0);
  });

  it("treats under-budget spending as already-committed (the budget is the promise)", () => {
    // User budgeted $3,000 but only spent $1,000. The other $2,000 isn't
    // free cash — it was reserved for grocery / gas / etc. and may still
    // be needed before month-end. We don't surface it as discretionary.
    const a = computeDiscretionary({ incomeCents: 500_000, budgetedCents: 300_000, earmarkedCents: 0, spentCents: 100_000 });
    const b = computeDiscretionary({ incomeCents: 500_000, budgetedCents: 300_000, earmarkedCents: 0, spentCents: 200_000 });
    expect(a.discretionaryCents).toBe(b.discretionaryCents);
  });

  it("handles a zero-income edge case without dividing by anything", () => {
    const r = computeDiscretionary({
      incomeCents:    0,
      budgetedCents:  0,
      earmarkedCents: 0,
      spentCents:     0,
    });
    expect(r.discretionaryCents).toBe(0);
    expect(r.committedCents).toBe(0);
  });
});
