import { roundupDelta, computeWeeklyRoundup } from "@/lib/roundup";

describe("roundupDelta", () => {
  test("$4.73 → 27¢ to round up", () => {
    expect(roundupDelta(473)).toBe(27);
  });
  test("$10.00 → 0 (no roundup)", () => {
    expect(roundupDelta(1000)).toBe(0);
  });
  test("$0.01 → 99¢", () => {
    expect(roundupDelta(1)).toBe(99);
  });
  test("$0 / negative → 0", () => {
    expect(roundupDelta(0)).toBe(0);
    expect(roundupDelta(-200)).toBe(0);
  });
});

describe("computeWeeklyRoundup", () => {
  test("sums roundups, excludes income, tracks count + earliest date", () => {
    const r = computeWeeklyRoundup([
      { amount_cents: 473,   date: "2026-05-18" }, // 27
      { amount_cents: 1234,  date: "2026-05-19" }, // 66
      { amount_cents: 1000,  date: "2026-05-20" }, //  0 (whole dollar)
      { amount_cents: -5000, date: "2026-05-19" }, //  0 (income)
      { amount_cents: 250,   date: "2026-05-17" }, // 50  ← earliest
    ]);
    expect(r.totalCents).toBe(27 + 66 + 50);
    expect(r.txnCount).toBe(3);
    expect(r.windowStart).toBe("2026-05-17");
  });

  test("empty input → zeros", () => {
    const r = computeWeeklyRoundup([]);
    expect(r.totalCents).toBe(0);
    expect(r.txnCount).toBe(0);
    expect(r.windowStart).toBeNull();
  });
});
