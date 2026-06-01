/**
 * Ask-your-money parsing + phrasing (the deterministic core; no AI).
 */

import { parseQuestion, timeframeRange, formatAnswer } from "@/lib/ask-money";

const CATS = ["Groceries", "Restaurants", "Gas", "Shopping", "Rent / Mortgage"];

describe("parseQuestion", () => {
  it("parses a spend-on-category question", () => {
    const i = parseQuestion("How much did I spend on groceries this month?", CATS);
    expect(i.metric).toBe("spend");
    expect(i.timeframe).toBe("this_month");
    expect(i.categoryQuery).toBe("Groceries");
    expect(i.understood).toBe(true);
  });

  it("maps an everyday alias to a real category", () => {
    const i = parseQuestion("what did I spend eating out last month", CATS);
    expect(i.categoryQuery).toBe("Restaurants");
    expect(i.timeframe).toBe("last_month");
  });

  it("detects income questions", () => {
    const i = parseQuestion("how much did I make this year", CATS);
    expect(i.metric).toBe("income");
    expect(i.timeframe).toBe("this_year");
  });

  it("detects top-category questions", () => {
    const i = parseQuestion("what was my biggest expense in the last 30 days", CATS);
    expect(i.metric).toBe("top_category");
    expect(i.timeframe).toBe("last_30d");
  });

  it("detects budget-remaining questions", () => {
    const i = parseQuestion("how much do I have left to spend this month", CATS);
    expect(i.metric).toBe("budget_remaining");
  });

  it("prefers the longest literal category match", () => {
    const i = parseQuestion("spend on rent / mortgage", CATS);
    expect(i.categoryQuery).toBe("Rent / Mortgage");
  });

  it("flags an unparseable question", () => {
    const i = parseQuestion("what is the meaning of life", CATS);
    expect(i.understood).toBe(false);
  });
});

describe("timeframeRange", () => {
  const today = new Date("2026-06-15T12:00:00Z");
  it("bounds this month", () => {
    expect(timeframeRange("this_month", today)).toMatchObject({ start: "2026-06-01", end: "2026-06-30" });
  });
  it("bounds last month", () => {
    expect(timeframeRange("last_month", today)).toMatchObject({ start: "2026-05-01", end: "2026-05-31" });
  });
  it("bounds last 30 days inclusive of today", () => {
    expect(timeframeRange("last_30d", today)).toMatchObject({ start: "2026-05-17", end: "2026-06-15" });
  });
  it("bounds this year to date", () => {
    expect(timeframeRange("this_year", today)).toMatchObject({ start: "2026-01-01", end: "2026-06-15" });
  });
});

describe("formatAnswer", () => {
  const range = timeframeRange("this_month", new Date("2026-06-15T12:00:00Z"));
  it("phrases a category spend answer with count", () => {
    const i = parseQuestion("spend on groceries this month", CATS);
    const a = formatAnswer({ intent: i, range, valueCents: 42_350, txnCount: 9 });
    expect(a).toBe("You spent $423.50 on Groceries this month across 9 transactions.");
  });
  it("phrases over-budget", () => {
    const i = parseQuestion("how much budget left this month", CATS);
    const a = formatAnswer({ intent: i, range, valueCents: -5_000 });
    expect(a).toContain("over budget");
  });
  it("phrases top category", () => {
    const i = parseQuestion("biggest expense this month", CATS);
    const a = formatAnswer({ intent: i, range, topCategory: { name: "Rent / Mortgage", cents: 150_000 } });
    expect(a).toContain("Rent / Mortgage");
  });
});
