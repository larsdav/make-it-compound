/**
 * Tests for exported helpers from lib/wins/detector.ts
 *
 * mondayOfThisWeek is exported explicitly and drives every detector's
 * date-window calculation — it must return the Monday of the current UTC week.
 */

import { mondayOfThisWeek } from "@/lib/wins/detector";

describe("mondayOfThisWeek", () => {
  it("returns a YYYY-MM-DD string", () => {
    const result = mondayOfThisWeek();
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("the returned date is a Monday (UTC day-of-week = 1)", () => {
    const result = mondayOfThisWeek();
    const day    = new Date(result + "T00:00:00Z").getUTCDay();
    expect(day).toBe(1); // 0=Sun, 1=Mon
  });

  it("returns the same Monday for every day in that week", () => {
    // Wednesday 2026-06-03 — Monday of that week is 2026-06-01.
    const wednesday = new Date("2026-06-03T12:00:00Z");
    expect(mondayOfThisWeek(wednesday)).toBe("2026-06-01");
  });

  it("returns Monday itself when `now` is already a Monday", () => {
    const monday = new Date("2026-06-01T00:00:00Z");
    expect(mondayOfThisWeek(monday)).toBe("2026-06-01");
  });

  it("returns the correct Monday for a Sunday (end of week)", () => {
    // Sunday 2026-06-07 — Monday of that same week is 2026-06-01.
    const sunday = new Date("2026-06-07T23:59:59Z");
    expect(mondayOfThisWeek(sunday)).toBe("2026-06-01");
  });

  it("rolls across a month boundary correctly", () => {
    // Thursday 2026-07-02 — Monday of that week is 2026-06-29.
    const thursday = new Date("2026-07-02T08:00:00Z");
    expect(mondayOfThisWeek(thursday)).toBe("2026-06-29");
  });

  it("rolls across a year boundary correctly", () => {
    // Wednesday 2026-01-07 — Monday of that week is 2026-01-05.
    const wednesday = new Date("2026-01-07T00:00:00Z");
    expect(mondayOfThisWeek(wednesday)).toBe("2026-01-05");
  });
});
