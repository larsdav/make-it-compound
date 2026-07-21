import { simulateTrajectory } from "@/lib/planning/whatif";

describe("simulateTrajectory", () => {
  const base = {
    startCents:               100_000_00,   // $100k
    monthlyContributionCents: 2_000_00,     // $2k/mo
    annualRealReturn:         0.05,
    targetCents:              1_000_000_00, // $1M
  };

  it("reaches the target in a plausible window (sanity vs closed-form)", () => {
    const { yearsToTarget } = simulateTrajectory(base);
    // FV annuity + growth closed-form puts $100k + $24k/yr @5% real at $1M
    // in ~17-18 years; the monthly-step sim should land in that range.
    expect(yearsToTarget).not.toBeNull();
    expect(yearsToTarget!).toBeGreaterThan(15);
    expect(yearsToTarget!).toBeLessThan(20);
  });

  it("already at target → 0 years", () => {
    const { yearsToTarget } = simulateTrajectory({ ...base, startCents: base.targetCents });
    expect(yearsToTarget).toBe(0);
  });

  it("a big purchase delays the target date", () => {
    const without = simulateTrajectory(base).yearsToTarget!;
    const withPurchase = simulateTrajectory({
      ...base,
      events: [{ yearOffset: 2, amountCents: 60_000_00 }],
    }).yearsToTarget!;
    expect(withPurchase).toBeGreaterThan(without);
  });

  it("an early purchase delays more than a late one (compounding)", () => {
    const early = simulateTrajectory({ ...base, events: [{ yearOffset: 1, amountCents: 50_000_00 }] }).yearsToTarget!;
    const late  = simulateTrajectory({ ...base, events: [{ yearOffset: 10, amountCents: 50_000_00 }] }).yearsToTarget!;
    expect(early).toBeGreaterThan(late);
  });

  it("zero contribution + zero return never reaches → null, bounded points", () => {
    const res = simulateTrajectory({
      startCents: 0, monthlyContributionCents: 0, annualRealReturn: 0, targetCents: 1_00,
    });
    expect(res.yearsToTarget).toBeNull();
    expect(res.points.length).toBeLessThanOrEqual(61); // 60y horizon + t0
  });

  it("points stop a couple of years past the hit (chart context, not the full horizon)", () => {
    const res = simulateTrajectory(base);
    const lastYear = res.points[res.points.length - 1]!.yearOffset;
    expect(lastYear).toBeLessThanOrEqual(Math.ceil(res.yearsToTarget!) + 2);
  });
});
