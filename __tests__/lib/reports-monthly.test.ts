/**
 * Tests for exported pure helpers in lib/reports/monthly.ts
 *
 * priorMonthRange is the date-window helper used by the monthly report cron.
 */

import { priorMonthRange } from "@/lib/reports/monthly";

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
