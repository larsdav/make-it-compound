/**
 * Shared household score resolver (lib/health-score-read) — the dedupe
 * contract that keeps every score surface showing the SAME number, plus
 * source-shape guards pinning the 2026-07-10 two-scores fix:
 *   • dashboard 47 vs Progress 79: the dashboard read household rows with an
 *     unstable same-week tie while Progress read only the viewer's own rows;
 *   • the scores diverged at all because scoreOneUser excluded only the
 *     scored user's OWN transfer categories from household-wide spend.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dedupeScoreRowsByWeek, type HouseholdScoreRow } from "@/lib/health-score-read";

function readSource(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const row = (
  userId: string,
  scoreDate: string,
  score: number,
  createdAt: string,
): HouseholdScoreRow => ({
  userId,
  score,
  scoreDate,
  components: "{}",
  narrative: null,
  createdAt,
});

// Inputs mirror the query contract: score_date DESC, created_at DESC.
describe("dedupeScoreRowsByWeek", () => {
  it("collapses a two-member household to one row per week (viewer's own row wins)", () => {
    const rows = [
      row("partner", "2026-07-06", 47, "2026-07-06T09:00:33.624Z"),
      row("viewer",  "2026-07-06", 79, "2026-07-06T09:00:33.383Z"),
      row("partner", "2026-06-29", 47, "2026-06-29T09:01:05.353Z"),
      row("viewer",  "2026-06-29", 57, "2026-06-29T09:01:05.204Z"),
    ];
    const deduped = dedupeScoreRowsByWeek(rows, "viewer");
    expect(deduped).toHaveLength(2);
    // The viewer's own row wins the week even when the partner's row is
    // newer-written — this is the exact shape of the 47-vs-79 report.
    expect(deduped[0]).toMatchObject({ scoreDate: "2026-07-06", score: 79, userId: "viewer" });
    expect(deduped[1]).toMatchObject({ scoreDate: "2026-06-29", score: 57, userId: "viewer" });
  });

  it("[latest, previous] are two different WEEKS, never two members' same-week rows", () => {
    const rows = [
      row("partner", "2026-07-06", 47, "2026-07-06T09:00:33.624Z"),
      row("viewer",  "2026-07-06", 79, "2026-07-06T09:00:33.383Z"),
      row("viewer",  "2026-06-29", 57, "2026-06-29T09:01:05.204Z"),
    ];
    const [latest, previous] = dedupeScoreRowsByWeek(rows, "viewer");
    expect(latest!.scoreDate).not.toBe(previous!.scoreDate);
    // Pre-fix dashboard delta compared 47 − 79 within one week; the deduped
    // pair yields the true week-over-week movement instead.
    expect(latest!.score - previous!.score).toBe(22);
  });

  it("falls back to the newest-written member row for weeks the viewer has no row", () => {
    const rows = [
      row("partner", "2026-07-06", 62, "2026-07-06T09:00:40.000Z"),
      row("other",   "2026-07-06", 55, "2026-07-06T09:00:20.000Z"),
      row("viewer",  "2026-06-29", 57, "2026-06-29T09:01:05.204Z"),
    ];
    const deduped = dedupeScoreRowsByWeek(rows, "viewer");
    // First row seen for the week is the newest-written (query orders
    // created_at DESC) — deterministic, unlike the old untied ORDER BY.
    expect(deduped[0]).toMatchObject({ scoreDate: "2026-07-06", score: 62, userId: "partner" });
    expect(deduped[1]).toMatchObject({ scoreDate: "2026-06-29", userId: "viewer" });
  });

  it("preserves newest-first week order and handles empty input", () => {
    expect(dedupeScoreRowsByWeek([], "viewer")).toEqual([]);
    const rows = [
      row("viewer", "2026-07-06", 79, "2026-07-06T09:00:00Z"),
      row("viewer", "2026-06-29", 57, "2026-06-29T09:00:00Z"),
      row("viewer", "2026-06-22", 84, "2026-06-22T09:00:00Z"),
    ];
    expect(dedupeScoreRowsByWeek(rows, "viewer").map((r) => r.scoreDate)).toEqual([
      "2026-07-06",
      "2026-06-29",
      "2026-06-22",
    ]);
  });

  it("solo user passes through unchanged", () => {
    const rows = [
      row("viewer", "2026-07-06", 79, "2026-07-06T09:00:00Z"),
      row("viewer", "2026-06-29", 57, "2026-06-29T09:00:00Z"),
    ];
    expect(dedupeScoreRowsByWeek(rows, "viewer")).toEqual(rows);
  });
});

// ─────────────────────────────────────────────────────────────────────
// Source-shape guards — the enforce-in-review halves of the same fix.
// ─────────────────────────────────────────────────────────────────────

describe("household-sum exclusion scoping (2026-07-10 household split-score bug)", () => {
  // Household transactions + a single member's transfer list is the
  // documented 2026-06-28 double-count bug class (lib/categories/system.ts)
  // — in weekly-score it made household members' scores diverge (47 vs 79);
  // weekly-digest had the identical pairing in its spend sums.
  it.each(["src/workers/cron/weekly-score.ts", "src/workers/cron/weekly-digest.ts"])(
    "%s uses the household-union exclusion, never the single-user list",
    (rel) => {
      const src = readSource(rel);
      expect(src).toMatch(/cashflowExclusionClauseForUsers\(scope\.userIds/);
      expect(src).not.toMatch(/getTransferCategoryIds\(/);
    },
  );

  it("scoreOneUser busts every household member's Progress cache after the write", () => {
    const src = readSource("src/workers/cron/weekly-score.ts");
    expect(src).toMatch(/scope\.userIds\.map\(\(id\) => invalidateProgressCache\(/);
  });
});

describe("every score surface reads through the shared resolver", () => {
  it.each([
    "app/api/health-score/latest/route.ts",
    "lib/health-score-seed.ts",
    "lib/progress/index.ts",
    "lib/coach/session-brief.ts",
    "lib/reports/monthly.ts",
    "src/workers/cron/weekly-digest.ts",
  ])("%s resolves scores via getHouseholdScoreHistory, not a raw table query", (rel) => {
    const src = readSource(rel);
    expect(src).toMatch(/getHouseholdScoreHistory\(/);
    expect(src).not.toMatch(/FROM budget_health_scores/);
  });
});
