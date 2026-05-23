import { computeSafeToSpend } from "@/lib/safe-to-spend";

describe("computeSafeToSpend", () => {
  test("happy path: $3000 budget, $1200 spent, $400 upcoming, on day 10 of 30", () => {
    const today = new Date(Date.UTC(2026, 4, 10)); // May 10, 2026 — 21 days left + today
    const r = computeSafeToSpend({
      totalBudgetedCents: 300_000,
      totalSpentCents:    120_000,
      upcomingBillsCents:  40_000,
      today,
    });
    expect(r.remainingCents).toBe(140_000);
    expect(r.daysRemaining).toBe(22);
    expect(r.dailyCents).toBe(Math.floor(140_000 / 22));
    expect(r.overspent).toBe(false);
  });

  test("overspent: spent + bills > budget", () => {
    const today = new Date(Date.UTC(2026, 4, 25));
    const r = computeSafeToSpend({
      totalBudgetedCents:  100_000,
      totalSpentCents:     150_000,
      upcomingBillsCents:    5_000,
      today,
    });
    expect(r.remainingCents).toBe(-55_000);
    expect(r.dailyCents).toBe(0);
    expect(r.overspent).toBe(true);
  });

  test("last day of month: daysRemaining = 1", () => {
    const today = new Date(Date.UTC(2026, 4, 31));
    const r = computeSafeToSpend({
      totalBudgetedCents: 100_000,
      totalSpentCents:     50_000,
      upcomingBillsCents:       0,
      today,
    });
    expect(r.daysRemaining).toBe(1);
    expect(r.dailyCents).toBe(50_000);
  });

  test("exactly zero remaining → dailyCents 0, overspent true", () => {
    const today = new Date(Date.UTC(2026, 4, 15));
    const r = computeSafeToSpend({
      totalBudgetedCents: 100_000,
      totalSpentCents:    100_000,
      upcomingBillsCents:       0,
      today,
    });
    expect(r.remainingCents).toBe(0);
    expect(r.dailyCents).toBe(0);
    expect(r.overspent).toBe(true);
  });
});
