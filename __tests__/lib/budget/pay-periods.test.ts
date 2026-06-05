import {
  currentPayPeriod,
  nextPayDateIso,
  expectedPeriodIncomeCents,
  daysLeftInPeriod,
  type PaySchedule,
} from "@/lib/budget/pay-periods";

describe("currentPayPeriod", () => {
  it("biweekly: steps 14 days from the anchor and contains the ref date", () => {
    const s: PaySchedule = { frequency: "biweekly", anchorDate: "2026-06-05", amountCents: null };
    // Same period as the anchor.
    expect(currentPayPeriod(s, "2026-06-10")).toEqual({ startIso: "2026-06-05", endIso: "2026-06-18" });
    // One period later.
    expect(currentPayPeriod(s, "2026-06-20")).toEqual({ startIso: "2026-06-19", endIso: "2026-07-02" });
  });

  it("biweekly: works for dates before the anchor (negative step)", () => {
    const s: PaySchedule = { frequency: "biweekly", anchorDate: "2026-06-05", amountCents: null };
    expect(currentPayPeriod(s, "2026-06-01")).toEqual({ startIso: "2026-05-22", endIso: "2026-06-04" });
  });

  it("weekly: 7-day window", () => {
    const s: PaySchedule = { frequency: "weekly", anchorDate: "2026-06-01", amountCents: null };
    expect(currentPayPeriod(s, "2026-06-03")).toEqual({ startIso: "2026-06-01", endIso: "2026-06-07" });
  });

  it("semimonthly: splits the month at the 15th", () => {
    const s: PaySchedule = { frequency: "semimonthly", anchorDate: "2026-06-01", amountCents: null };
    expect(currentPayPeriod(s, "2026-06-10")).toEqual({ startIso: "2026-06-01", endIso: "2026-06-15" });
    expect(currentPayPeriod(s, "2026-06-15")).toEqual({ startIso: "2026-06-01", endIso: "2026-06-15" });
    expect(currentPayPeriod(s, "2026-06-16")).toEqual({ startIso: "2026-06-16", endIso: "2026-06-30" });
    // February end-of-month is respected.
    expect(currentPayPeriod(s, "2026-02-20")).toEqual({ startIso: "2026-02-16", endIso: "2026-02-28" });
  });

  it("monthly: the whole calendar month", () => {
    const s: PaySchedule = { frequency: "monthly", anchorDate: "2026-06-01", amountCents: null };
    expect(currentPayPeriod(s, "2026-06-20")).toEqual({ startIso: "2026-06-01", endIso: "2026-06-30" });
  });
});

describe("nextPayDateIso", () => {
  it("biweekly: 14 days after the current period start", () => {
    const s: PaySchedule = { frequency: "biweekly", anchorDate: "2026-06-05", amountCents: null };
    expect(nextPayDateIso(s, "2026-06-10")).toBe("2026-06-19");
  });
  it("semimonthly: first half → the 16th; second half → next month's 1st", () => {
    const s: PaySchedule = { frequency: "semimonthly", anchorDate: "2026-06-01", amountCents: null };
    expect(nextPayDateIso(s, "2026-06-10")).toBe("2026-06-16");
    expect(nextPayDateIso(s, "2026-06-20")).toBe("2026-07-01");
    expect(nextPayDateIso(s, "2026-12-20")).toBe("2027-01-01");
  });
  it("monthly: the 1st of next month, rolling the year", () => {
    const s: PaySchedule = { frequency: "monthly", anchorDate: "2026-12-01", amountCents: null };
    expect(nextPayDateIso(s, "2026-12-15")).toBe("2027-01-01");
  });
});

describe("expectedPeriodIncomeCents", () => {
  it("prefers an explicit per-check amount", () => {
    const s: PaySchedule = { frequency: "biweekly", anchorDate: "2026-06-05", amountCents: 250000 };
    expect(expectedPeriodIncomeCents(s, 600000)).toBe(250000);
  });
  it("derives from monthly income by cadence when no explicit amount", () => {
    expect(expectedPeriodIncomeCents({ frequency: "biweekly", anchorDate: "2026-06-05", amountCents: null }, 600000)).toBe(Math.round((600000 * 12) / 26));
    expect(expectedPeriodIncomeCents({ frequency: "weekly", anchorDate: "2026-06-05", amountCents: null }, 600000)).toBe(Math.round((600000 * 12) / 52));
    expect(expectedPeriodIncomeCents({ frequency: "semimonthly", anchorDate: "2026-06-05", amountCents: null }, 600000)).toBe(300000);
    expect(expectedPeriodIncomeCents({ frequency: "monthly", anchorDate: "2026-06-05", amountCents: null }, 600000)).toBe(600000);
  });
});

describe("daysLeftInPeriod", () => {
  it("counts inclusive of today through period end", () => {
    const s: PaySchedule = { frequency: "biweekly", anchorDate: "2026-06-05", amountCents: null };
    // Period 06-05..06-18; on 06-15 → 15,16,17,18 = 4 days.
    expect(daysLeftInPeriod(s, "2026-06-15")).toBe(4);
    // On the last day → 1.
    expect(daysLeftInPeriod(s, "2026-06-18")).toBe(1);
  });
});
