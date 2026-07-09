import { splitFiftyThirtyTwenty } from "@/lib/calculators/fifty-thirty-twenty";

describe("splitFiftyThirtyTwenty", () => {
  it("splits a round income exactly 50/30/20", () => {
    expect(splitFiftyThirtyTwenty(5000)).toEqual({ needs: 2500, wants: 1500, savings: 1000 });
  });

  it("always sums back to the entered income (remainder-safe rounding)", () => {
    for (const income of [100.01, 4321.57, 0.03, 1234.99, 7777.77]) {
      const { needs, wants, savings } = splitFiftyThirtyTwenty(income);
      expect(needs + wants + savings).toBeCloseTo(income, 2);
      // Each part is a clean cent value.
      for (const part of [needs, wants, savings]) {
        expect(Math.round(part * 100)).toBeCloseTo(part * 100, 6);
      }
    }
  });

  it("clamps garbage input (negative, NaN, Infinity) to a zero split", () => {
    for (const bad of [-500, NaN, Infinity, -0.01]) {
      expect(splitFiftyThirtyTwenty(bad)).toEqual({ needs: 0, wants: 0, savings: 0 });
    }
  });

  it("keeps proportions: needs is half, savings is a fifth", () => {
    const { needs, wants, savings } = splitFiftyThirtyTwenty(4500);
    expect(needs).toBe(2250);
    expect(wants).toBe(1350);
    expect(savings).toBe(900);
  });
});
