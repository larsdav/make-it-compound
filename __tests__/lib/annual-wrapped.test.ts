/**
 * lib/reports/annual.ts — pure derivations behind Compound Wrapped (WS-14).
 * The DB aggregation reuses the monthly report's proven scope/exclusion
 * helpers; what needs pinning here is the year window and the savings-rate
 * clamp the page/card/cron all trust.
 */
jest.mock("@/lib/household", () => ({}));
jest.mock("@/lib/categories/system", () => ({}));
jest.mock("@/lib/db/ledger", () => ({}));

import { wrappedWindow, deriveSavingsRatePct, currentWrappedYear, MIN_WRAPPED_MONTHS } from "@/lib/reports/annual";

describe("wrappedWindow", () => {
  it("spans exactly one calendar year, half-open", () => {
    expect(wrappedWindow(2026)).toEqual({ from: "2026-01-01", to: "2027-01-01" });
    expect(wrappedWindow(1999)).toEqual({ from: "1999-01-01", to: "2000-01-01" });
  });
});

describe("deriveSavingsRatePct", () => {
  it("computes (income − spend) / income as a rounded percent", () => {
    expect(deriveSavingsRatePct(100_000, 80_000)).toBe(20);
    expect(deriveSavingsRatePct(120_000, 90_000)).toBe(25);
  });

  it("clamps an over-spent year to 0, never negative", () => {
    expect(deriveSavingsRatePct(100_000, 150_000)).toBe(0);
  });

  it("clamps to 100 and handles zero spend", () => {
    expect(deriveSavingsRatePct(100_000, 0)).toBe(100);
  });

  it("returns null when income is zero/negative (no rate story to tell)", () => {
    expect(deriveSavingsRatePct(0, 50_000)).toBeNull();
    expect(deriveSavingsRatePct(-5, 0)).toBeNull();
  });
});

describe("MIN_WRAPPED_MONTHS", () => {
  it("requires a real slice of the year before Wrapped shows", () => {
    expect(MIN_WRAPPED_MONTHS).toBe(3);
  });
});

describe("currentWrappedYear", () => {
  it("shows the previous year through January (Wrapped shouldn't vanish at midnight)", () => {
    expect(currentWrappedYear(new Date(Date.UTC(2027, 0, 15)))).toBe(2026);
    expect(currentWrappedYear(new Date(Date.UTC(2027, 0, 1)))).toBe(2026);
  });

  it("shows the current year from February on", () => {
    expect(currentWrappedYear(new Date(Date.UTC(2026, 1, 1)))).toBe(2026);
    expect(currentWrappedYear(new Date(Date.UTC(2026, 11, 27)))).toBe(2026);
  });
});
