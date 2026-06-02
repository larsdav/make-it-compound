import { pickMonthlyIncome } from "@/lib/income";

describe("pickMonthlyIncome", () => {
  test("prefers a derived trailing average over the declared value", () => {
    const r = pickMonthlyIncome({ derivedTrailingAvgCents: 612_345, declaredCents: 500_000, trailingMonths: 3 });
    expect(r).toEqual({ monthlyIncomeCents: 612_345, source: "derived", trailingMonths: 3 });
  });

  test("falls back to declared when there is no derived figure", () => {
    const r = pickMonthlyIncome({ derivedTrailingAvgCents: null, declaredCents: 500_000 });
    expect(r).toEqual({ monthlyIncomeCents: 500_000, source: "declared" });
  });

  test("treats a sub-floor derived figure as noise and falls back", () => {
    const r = pickMonthlyIncome({ derivedTrailingAvgCents: 50, declaredCents: 500_000 });
    expect(r.source).toBe("declared");
    expect(r.monthlyIncomeCents).toBe(500_000);
  });

  test("none when neither source is usable", () => {
    expect(pickMonthlyIncome({ derivedTrailingAvgCents: null, declaredCents: null }))
      .toEqual({ monthlyIncomeCents: 0, source: "none" });
    expect(pickMonthlyIncome({ derivedTrailingAvgCents: 0, declaredCents: 0 }))
      .toEqual({ monthlyIncomeCents: 0, source: "none" });
  });
});
