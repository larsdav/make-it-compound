import {
  billHitsMonth,
  billOccurrenceDays,
  billsMonthTotalCents,
  daysInMonth,
  projectSubMonthlyDays,
  type BillCadence,
} from "../bills";

function bill(overrides: Partial<BillCadence>): BillCadence {
  return {
    typicalCents: 1000,
    expectedCents: null,
    typicalDay: 15,
    frequencyMonths: 1,
    frequencyDays: null,
    lastDate: null,
    anchorMonth: null,
    ...overrides,
  };
}

describe("daysInMonth", () => {
  it("handles 30/31-day months and leap February", () => {
    expect(daysInMonth("2026-06")).toBe(30);
    expect(daysInMonth("2026-07")).toBe(31);
    expect(daysInMonth("2026-02")).toBe(28);
    expect(daysInMonth("2028-02")).toBe(29);
  });
});

describe("projectSubMonthlyDays", () => {
  it("projects weekly occurrences forward from the anchor", () => {
    // Anchor Fri 2026-05-29; weekly hits in June 2026: 5, 12, 19, 26.
    expect(projectSubMonthlyDays("2026-05-29", 7, 2026, 6, 30)).toEqual([5, 12, 19, 26]);
  });

  it("includes an anchor that falls inside the month", () => {
    // Anchor 2026-06-10, biweekly: hits 10 and 24 plus the prior step if in-month.
    expect(projectSubMonthlyDays("2026-06-10", 14, 2026, 6, 30)).toEqual([10, 24]);
  });

  it("projects backward when the anchor is after the month", () => {
    // Anchor in July, weekly — June still gets ~4-5 occurrences.
    const days = projectSubMonthlyDays("2026-07-03", 7, 2026, 6, 30);
    expect(days).toEqual([5, 12, 19, 26]);
  });
});

describe("billHitsMonth", () => {
  it("monthly bills hit every month", () => {
    expect(billHitsMonth(bill({}), "2026-06")).toBe(true);
  });

  it("quarterly bills hit only on-cadence months from the anchor", () => {
    const q = bill({ frequencyMonths: 3, anchorMonth: "2026-04" });
    expect(billHitsMonth(q, "2026-04")).toBe(true);
    expect(billHitsMonth(q, "2026-05")).toBe(false);
    expect(billHitsMonth(q, "2026-06")).toBe(false);
    expect(billHitsMonth(q, "2026-07")).toBe(true);
    // Months before the anchor never hit.
    expect(billHitsMonth(q, "2026-01")).toBe(false);
  });

  it("falls back to true without an anchor month", () => {
    expect(billHitsMonth(bill({ frequencyMonths: 3 }), "2026-06")).toBe(true);
  });

  it("sub-monthly bills always hit", () => {
    expect(billHitsMonth(bill({ frequencyDays: 7, frequencyMonths: 0 }), "2026-06")).toBe(true);
  });
});

describe("billOccurrenceDays / billsMonthTotalCents", () => {
  it("counts a weekly bill once per occurrence, not once per month", () => {
    const weekly = bill({
      typicalCents: 5000,
      frequencyDays: 7,
      frequencyMonths: 0,
      lastDate: "2026-05-29",
    });
    expect(billOccurrenceDays(weekly, "2026-06")).toEqual([5, 12, 19, 26]);
    expect(billsMonthTotalCents([weekly], "2026-06")).toBe(20000);
  });

  it("clamps a typicalDay-31 monthly bill into shorter months", () => {
    const eom = bill({ typicalDay: 31 });
    expect(billOccurrenceDays(eom, "2026-06")).toEqual([30]);
  });

  it("skips quarterly bills in off months and counts them in hit months", () => {
    const q = bill({ typicalCents: 12000, frequencyMonths: 3, anchorMonth: "2026-04" });
    expect(billsMonthTotalCents([q], "2026-06")).toBe(0);
    expect(billsMonthTotalCents([q], "2026-07")).toBe(12000);
  });

  it("prefers a user-pinned expected amount over the average", () => {
    const pinned = bill({ typicalCents: 999, expectedCents: 1500 });
    expect(billsMonthTotalCents([pinned], "2026-06")).toBe(1500);
  });
});
