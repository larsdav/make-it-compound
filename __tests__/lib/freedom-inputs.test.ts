import { averageMonthlySpendCents } from "@/lib/freedom-inputs";

// Window the engine uses when "today" is in June 2026: Dec 2025 → May 2026
// inclusive (windowEnd is exclusive, first-of-current-month).
const WINDOW_START = "2025-12-01";
const WINDOW_END = "2026-06-01";

describe("averageMonthlySpendCents", () => {
  test("sparse history divides by complete months, not the window length (the bug)", () => {
    // Real prod shape: history starts 2026-02-20 (partial), then 3 full months.
    const perMonth = [
      { month: "2026-02", spendCents: 193_472 }, // partial — excluded
      { month: "2026-03", spendCents: 880_034 },
      { month: "2026-04", spendCents: 827_373 },
      { month: "2026-05", spendCents: 940_534 },
    ];
    const avg = averageMonthlySpendCents(perMonth, "2026-02-20", WINDOW_START, WINDOW_END);
    // Mar+Apr+May = 2,647,941 over 3 complete months = 882,647.
    expect(avg).toBe(882_647);
    // Regression guard: must NOT be the old divide-by-6 result.
    const oldDivideBySix = Math.round((193_472 + 880_034 + 827_373 + 940_534) / 6);
    expect(avg).not.toBe(oldDivideBySix); // 473,569
  });

  test("history starting on the 1st counts that month as complete", () => {
    const perMonth = [
      { month: "2026-03", spendCents: 600_000 },
      { month: "2026-04", spendCents: 600_000 },
      { month: "2026-05", spendCents: 600_000 },
    ];
    const avg = averageMonthlySpendCents(perMonth, "2026-03-01", WINDOW_START, WINDOW_END);
    expect(avg).toBe(600_000); // 1,800,000 / 3
  });

  test("history older than the window → full window length, including $0 months", () => {
    // Long-tenured user with a quiet April. firstTxn predates the window, so
    // all 6 months are complete; April's $0 must drag the average down.
    const perMonth = [
      { month: "2025-12", spendCents: 600_000 },
      { month: "2026-01", spendCents: 600_000 },
      { month: "2026-02", spendCents: 600_000 },
      { month: "2026-03", spendCents: 600_000 },
      // 2026-04 absent → $0
      { month: "2026-05", spendCents: 600_000 },
    ];
    const avg = averageMonthlySpendCents(perMonth, "2024-01-15", WINDOW_START, WINDOW_END);
    expect(avg).toBe(Math.round(3_000_000 / 6)); // 500,000 — April counted as 0
  });

  test("less than one complete month → spread over populated span, not the window", () => {
    // Connected mid-May; only a partial May stub exists.
    const perMonth = [{ month: "2026-05", spendCents: 250_000 }];
    const avg = averageMonthlySpendCents(perMonth, "2026-05-18", WINDOW_START, WINDOW_END);
    expect(avg).toBe(250_000); // span = 1 month, not 6
  });

  test("no history → 0", () => {
    expect(averageMonthlySpendCents([], null, WINDOW_START, WINDOW_END)).toBe(0);
  });

  test("empty window (start >= end) → 0", () => {
    expect(averageMonthlySpendCents([{ month: "2026-05", spendCents: 1 }], "2026-05-01", "2026-06-01", "2026-06-01")).toBe(0);
  });
});
