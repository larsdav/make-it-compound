/**
 * Tests for exported pure helpers in lib/reports/monthly.ts
 *
 * priorMonthRange is the date-window helper used by the monthly report cron.
 */

import { priorMonthRange, monthlyReportSchema } from "@/lib/reports/monthly";

describe("monthlyReportSchema backward compatibility", () => {
  // A report payload as written by the cron BEFORE safeToSpendCents existed
  // (added 2026-06-08). Every field the schema requires, minus safeToSpendCents.
  const legacyReport = {
    month: "2026-05",
    label: "May 2026",
    headline: "Your May in numbers.",
    totalIncomeCents: 500000,
    totalSpentCents: 320000,
    totalSavedCents: 180000,
    topCategories: [],
    biggestWin: null,
    goalProgress: [],
    healthScore: 72,
    prevHealthScore: 68,
    coachInsight: null,
    nextMonthPreview: "Keep it up.",
    generatedAt: "2026-06-01T07:00:00.000Z",
  };

  it("parses a pre-safeToSpendCents report and defaults the field to null", () => {
    // Regression: a newly-added REQUIRED field must not silently drop every
    // report written before it existed (listMonthlyReports / the [month] route
    // skip any payload that fails safeParse). safeToSpendCents is .default(null)
    // so legacy reports still surface. Any future field MUST be optional/default.
    const parsed = monthlyReportSchema.safeParse(legacyReport);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.safeToSpendCents).toBeNull();
  });

  it("defaults showBudgetComparison to true on a legacy report (all were classic)", () => {
    // Same back-compat rule for the 2026-07-01 field: legacy reports predate any
    // budget method, so treating them as classic (budget verdicts allowed) keeps
    // their original rendering. .default(true), never bare .optional().
    const parsed = monthlyReportSchema.safeParse(legacyReport);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.showBudgetComparison).toBe(true);
  });
});

describe("priorMonthRange", () => {
  it("returns from/to/key/label fields", () => {
    const result = priorMonthRange(new Date("2026-06-05T10:00:00Z"));
    expect(result).toHaveProperty("from");
    expect(result).toHaveProperty("to");
    expect(result).toHaveProperty("key");
    expect(result).toHaveProperty("label");
  });

  it("from is the first day of the prior month (UTC)", () => {
    const result = priorMonthRange(new Date("2026-06-05T10:00:00Z"));
    expect(result.from).toBe("2026-05-01");
  });

  it("to is the first day of the current month (exclusive upper bound)", () => {
    const result = priorMonthRange(new Date("2026-06-05T10:00:00Z"));
    expect(result.to).toBe("2026-06-01");
  });

  it("key is YYYY-MM of the prior month", () => {
    const result = priorMonthRange(new Date("2026-06-05T00:00:00Z"));
    expect(result.key).toBe("2026-05");
  });

  it("label is the English month + year of the prior month", () => {
    const result = priorMonthRange(new Date("2026-06-05T00:00:00Z"));
    expect(result.label).toMatch(/May 2026/i);
  });

  it("handles year rollover correctly (January → prior is December of last year)", () => {
    const result = priorMonthRange(new Date("2026-01-15T00:00:00Z"));
    expect(result.from).toBe("2025-12-01");
    expect(result.to).toBe("2026-01-01");
    expect(result.key).toBe("2025-12");
    expect(result.label).toMatch(/December 2025/i);
  });

  it("handles month with 31 days (March → February from)", () => {
    const result = priorMonthRange(new Date("2026-03-01T00:00:00Z"));
    expect(result.from).toBe("2026-02-01");
    expect(result.to).toBe("2026-03-01");
    expect(result.key).toBe("2026-02");
  });

  it("uses the current date when no argument is passed", () => {
    // Can't assert the exact value without mocking Date, but it should not throw
    // and the to field should be the first of the current month.
    const result = priorMonthRange();
    expect(result.from).toMatch(/^\d{4}-\d{2}-01$/);
    expect(result.to).toMatch(/^\d{4}-\d{2}-01$/);
    const fromDate = new Date(result.from + "T00:00:00Z");
    const toDate   = new Date(result.to   + "T00:00:00Z");
    // `to` is exactly one month after `from`
    expect(toDate.getUTCMonth()).toBe((fromDate.getUTCMonth() + 1) % 12);
  });
});
