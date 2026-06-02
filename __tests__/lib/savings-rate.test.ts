import { blendedSavingsRate } from "@/lib/savings-rate";

describe("blendedSavingsRate", () => {
  test("single month: (income - expense) / income", () => {
    const r = blendedSavingsRate([{ income: 10_000, expense: 8_000 }]);
    expect(r.rate).toBe(20);
    expect(r.months).toBe(1);
  });

  test("blends dollar-weighted across months, not the mean of percentages", () => {
    // Month A: $2k income, $3k expense -> -50%.  Month B: $10k income, $7k -> +30%.
    // Mean of percentages would be -10%. Correct dollar-weighted blend:
    // (12k - 10k) / 12k = +16.67% -> 17.
    const r = blendedSavingsRate([
      { income: 2_000, expense: 3_000 },
      { income: 10_000, expense: 7_000 },
    ]);
    expect(r.rate).toBe(17);
    expect(r.months).toBe(2);
  });

  test("smooths a one-off lump but stays negative when the window truly overspends", () => {
    // A normal saver month + a big home-repair month. Still net-negative overall,
    // but far less extreme than the repair month alone (-360%).
    const r = blendedSavingsRate([
      { income: 8_000, expense: 6_000 }, // +25%
      { income: 8_000, expense: 45_000 }, // repair month, -462%
    ]);
    // (16k - 51k) / 16k = -218.75% -> -219
    expect(r.rate).toBe(-219);
  });

  test("months with no activity contribute nothing and aren't counted", () => {
    const r = blendedSavingsRate([
      { income: 0, expense: 0 },
      { income: 5_000, expense: 4_000 },
      { income: 0, expense: 0 },
    ]);
    expect(r.rate).toBe(20);
    expect(r.months).toBe(1);
  });

  test("returns null rate when the window has no income (undefined, not 0%)", () => {
    const r = blendedSavingsRate([{ income: 0, expense: 3_000 }]);
    expect(r.rate).toBeNull();
    expect(r.months).toBe(1);
  });

  test("empty window: null rate, zero months", () => {
    const r = blendedSavingsRate([]);
    expect(r.rate).toBeNull();
    expect(r.months).toBe(0);
  });

  test("negative rate when expenses exceed income", () => {
    // David's real case: 4 months, genuinely overspent.
    const r = blendedSavingsRate([
      { income: 327_132, expense: 193_472 },
      { income: 646_331, expense: 880_034 },
      { income: 649_213, expense: 827_373 },
      { income: 787_944, expense: 939_379 },
    ]);
    // (2,410,620 - 2,840,258) / 2,410,620 = -17.8% -> -18
    expect(r.rate).toBe(-18);
    expect(r.months).toBe(4);
  });
});
