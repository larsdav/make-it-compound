/**
 * 50/30/20 percentage math — the sliders' proportional-redistribution rule
 * and the integers-summing-to-100 invariant the API enforces with the
 * stable code `percentages_invalid`. See specs/budget-methods.md.
 */

import {
  percentagesSumTo100,
  redistributePercentages,
  type BucketPercentages,
} from "@/lib/budget-methods/fifty-thirty-twenty/percentages";
import { fiftyThirtyTwentyTargetCents } from "@/lib/budget-methods/types";

const CLASSIC: BucketPercentages = { needs: 50, wants: 30, savings: 20 };

describe("redistributePercentages", () => {
  it("spreads a slider move proportionally across the other two buckets", () => {
    // needs 50→60: the missing 10 comes from wants/savings at their 30:20 ratio.
    expect(redistributePercentages(CLASSIC, "needs", 60)).toEqual({ needs: 60, wants: 24, savings: 16 });
  });

  it("always returns integers summing to exactly 100", () => {
    let p = CLASSIC;
    // Walk a slider through awkward values — the invariant must hold at every step.
    for (const v of [33, 67, 1, 99, 50, 0, 100, 37]) {
      p = redistributePercentages(p, "wants", v);
      expect(percentagesSumTo100(p)).toBe(true);
    }
  });

  it("splits evenly when the other two buckets are both zero", () => {
    expect(redistributePercentages({ needs: 100, wants: 0, savings: 0 }, "needs", 50))
      .toEqual({ needs: 50, wants: 25, savings: 25 });
  });

  it("clamps the moved slider into [0, 100] and rounds float input", () => {
    expect(redistributePercentages(CLASSIC, "savings", 150).savings).toBe(100);
    expect(redistributePercentages(CLASSIC, "savings", -5).savings).toBe(0);
    expect(percentagesSumTo100(redistributePercentages(CLASSIC, "savings", 33.333))).toBe(true);
  });

  it("never produces a negative bucket", () => {
    const p = redistributePercentages({ needs: 98, wants: 1, savings: 1 }, "needs", 100);
    expect(p).toEqual({ needs: 100, wants: 0, savings: 0 });
  });
});

describe("percentagesSumTo100", () => {
  it("accepts integer splits that total 100", () => {
    expect(percentagesSumTo100(CLASSIC)).toBe(true);
    expect(percentagesSumTo100({ needs: 60, wants: 20, savings: 20 })).toBe(true);
  });

  it("rejects non-100 sums and non-integer values", () => {
    expect(percentagesSumTo100({ needs: 50, wants: 30, savings: 21 })).toBe(false);
    expect(percentagesSumTo100({ needs: 50.5, wants: 29.5, savings: 20 })).toBe(false);
  });
});

describe("fiftyThirtyTwentyTargetCents", () => {
  it("derives the dollar target from income × pct (rounded to a cent)", () => {
    expect(fiftyThirtyTwentyTargetCents(500_000, 50)).toBe(250_000);
    expect(fiftyThirtyTwentyTargetCents(333_333, 30)).toBe(100_000); // 99_999.9 → round
  });

  it("returns null when income is unknown — never a stale stored amount", () => {
    expect(fiftyThirtyTwentyTargetCents(null, 50)).toBeNull();
  });
});
