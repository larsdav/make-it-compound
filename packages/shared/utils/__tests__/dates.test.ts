import { formatDate, groupByDate, monthLabel, ordinal, parseApiDate, currentMonthKey } from "../dates";

describe("ordinal", () => {
  it("uses st/nd/rd/th including the 11-13 exceptions and 20s", () => {
    expect(ordinal(1)).toBe("1st");
    expect(ordinal(2)).toBe("2nd");
    expect(ordinal(3)).toBe("3rd");
    expect(ordinal(4)).toBe("4th");
    expect(ordinal(11)).toBe("11th");
    expect(ordinal(12)).toBe("12th");
    expect(ordinal(13)).toBe("13th");
    expect(ordinal(21)).toBe("21st");
    expect(ordinal(22)).toBe("22nd");
    expect(ordinal(23)).toBe("23rd");
    expect(ordinal(31)).toBe("31st");
  });
});

describe("parseApiDate", () => {
  it("parses YYYY-MM-DD as a LOCAL date (no UTC day shift)", () => {
    const d = parseApiDate("2026-06-09");
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(5);
    expect(d.getDate()).toBe(9);
  });
});

describe("formatDate", () => {
  it("formats in three styles", () => {
    expect(formatDate("2026-06-09", "short")).toBe("Jun 9");
    expect(formatDate("2026-06-09", "medium")).toBe("Jun 9, 2026");
    expect(formatDate("2026-06-09", "long")).toBe("June 9, 2026");
  });

  it("returns empty string for invalid input", () => {
    expect(formatDate("not-a-date")).toBe("");
  });
});

describe("monthLabel", () => {
  it("formats YYYY-MM keys", () => {
    expect(monthLabel("2026-06")).toBe("June 2026");
    expect(monthLabel("2026-01")).toBe("January 2026");
  });

  it("passes through malformed keys", () => {
    expect(monthLabel("garbage")).toBe("garbage");
  });
});

describe("currentMonthKey", () => {
  it("zero-pads the month", () => {
    expect(currentMonthKey(new Date(2026, 0, 15))).toBe("2026-01");
    expect(currentMonthKey(new Date(2026, 11, 1))).toBe("2026-12");
  });
});

describe("groupByDate", () => {
  it("groups items by date preserving order", () => {
    const items = [
      { id: "a", date: "2026-06-09" },
      { id: "b", date: "2026-06-09" },
      { id: "c", date: "2026-06-08" },
    ];
    const groups = groupByDate(items, (t) => t.date);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({ date: "2026-06-09", items: [items[0], items[1]] });
    expect(groups[1]).toEqual({ date: "2026-06-08", items: [items[2]] });
  });

  it("handles empty input", () => {
    expect(groupByDate([], () => "x")).toEqual([]);
  });
});
