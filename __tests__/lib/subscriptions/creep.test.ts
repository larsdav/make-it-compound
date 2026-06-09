import { computeSubscriptionCreep, type SubscriptionCreepInput } from "@/lib/subscriptions/creep";

const sub = (
  merchant: string,
  currentMonthlyCents: number,
  baselineMonthlyCents: number | null,
): SubscriptionCreepInput => ({ merchant, currentMonthlyCents, baselineMonthlyCents });

describe("computeSubscriptionCreep", () => {
  it("returns null with no subscriptions", () => {
    expect(computeSubscriptionCreep([])).toBeNull();
  });

  it("returns null when the delta is below the minimum threshold", () => {
    // $0.50 drift, default min is $1.
    expect(computeSubscriptionCreep([sub("Netflix", 15_50, 15_00)])).toBeNull();
  });

  it("reports positive creep from a price increase", () => {
    const r = computeSubscriptionCreep([
      sub("Netflix", 22_99, 15_49),
      sub("Spotify", 11_99, 11_99),
    ]);
    expect(r).not.toBeNull();
    expect(r!.currentTotalCents).toBe(34_98);
    expect(r!.baselineTotalCents).toBe(27_48);
    expect(r!.deltaCents).toBe(7_50);
    expect(r!.increasedCount).toBe(1);
    expect(r!.newCount).toBe(0);
    expect(r!.pctChange).toBeCloseTo((7_50 / 27_48) * 100, 5);
  });

  it("treats a subscription with no baseline as new spend (creep)", () => {
    const r = computeSubscriptionCreep([
      sub("Netflix", 15_49, 15_49),
      sub("NewGymApp", 9_99, null),
    ]);
    expect(r!.newCount).toBe(1);
    expect(r!.baselineTotalCents).toBe(15_49);
    expect(r!.deltaCents).toBe(9_99);
  });

  it("reports a negative delta when costs fell (e.g. a cancellation modeled as lower current)", () => {
    const r = computeSubscriptionCreep([
      sub("Netflix", 9_99, 15_49),
    ]);
    expect(r!.deltaCents).toBe(-5_50);
    expect(r!.increasedCount).toBe(0);
  });

  it("returns null pctChange when the baseline total is zero (all new)", () => {
    const r = computeSubscriptionCreep([sub("NewApp", 9_99, null)]);
    expect(r!.baselineTotalCents).toBe(0);
    expect(r!.pctChange).toBeNull();
    expect(r!.deltaCents).toBe(9_99);
  });

  it("honors a custom minimum delta", () => {
    // $6 delta, min $10 → suppressed.
    expect(computeSubscriptionCreep([sub("X", 20_00, 14_00)], 10_00)).toBeNull();
    // same delta, min $1 → surfaced.
    expect(computeSubscriptionCreep([sub("X", 20_00, 14_00)], 1_00)).not.toBeNull();
  });
});
