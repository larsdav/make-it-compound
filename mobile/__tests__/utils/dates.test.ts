/**
 * Shared date utils. Plain "YYYY-MM-DD" strings parse as LOCAL dates (never
 * UTC midnight), so labels don't shift a day in western timezones.
 */

import { describe, expect, it } from "vitest";
import { formatDate, groupByDate, monthLabel, currentMonthKey, parseApiDate } from "@compound/shared";

describe("formatDate", () => {
  it("formats an ISO date string at each style", () => {
    expect(formatDate("2026-06-09", "short")).toBe("Jun 9");
    expect(formatDate("2026-06-09", "medium")).toBe("Jun 9, 2026");
    expect(formatDate("2026-06-09", "long")).toBe("June 9, 2026");
  });

  it("defaults to medium style", () => {
    expect(formatDate("2026-06-09")).toBe("Jun 9, 2026");
  });

  it("returns empty string for garbage", () => {
    expect(formatDate("not-a-date")).toBe("");
  });
});

describe("parseApiDate", () => {
  it("parses date-only strings as LOCAL dates (no UTC day shift)", () => {
    const d = parseApiDate("2026-06-09");
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(5);
    expect(d.getDate()).toBe(9);
  });
});

describe("groupByDate", () => {
  interface Txn { id: string; date: string }
  const txns: Txn[] = [
    { id: "a", date: "2026-06-10" },
    { id: "b", date: "2026-06-10" },
    { id: "c", date: "2026-06-09" },
    { id: "d", date: "2026-06-01" },
  ];

  it("groups a date-descending list into per-day sections preserving order", () => {
    const groups = groupByDate(txns, (t) => t.date);
    expect(groups.map((g) => g.date)).toEqual(["2026-06-10", "2026-06-09", "2026-06-01"]);
    expect(groups[0]!.items.map((t) => t.id)).toEqual(["a", "b"]);
    expect(groups[1]!.items.map((t) => t.id)).toEqual(["c"]);
  });

  it("returns no groups for an empty list", () => {
    expect(groupByDate([], () => "")).toEqual([]);
  });
});

describe("monthLabel", () => {
  it("returns a formatted month label from a YYYY-MM key", () => {
    expect(monthLabel("2026-06")).toBe("June 2026");
  });

  it("passes through non-month strings unchanged", () => {
    expect(monthLabel("garbage")).toBe("garbage");
  });
});

describe("currentMonthKey", () => {
  it("formats the given date as YYYY-MM", () => {
    expect(currentMonthKey(new Date(2026, 5, 10))).toBe("2026-06");
    expect(currentMonthKey(new Date(2026, 0, 1))).toBe("2026-01");
  });
});
