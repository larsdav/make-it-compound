/**
 * Shared household-scoped reader for `budget_health_scores` — the ONE query
 * path every score surface resolves through: the dashboard card
 * (GET /api/health-score/latest + the server seed) and the Progress surface
 * (lib/progress, behind both the web page and GET /api/progress).
 *
 * Why household-scoped with a per-week dedupe: scores are computed per
 * member, but a household shares budgets/spend, so members' rows describe
 * the SAME underlying week — identical by construction since the 2026-07-10
 * exclusion-scoping fix in weekly-score.ts. Rows written BEFORE that fix can
 * genuinely differ (the scored user's own transfer list was applied to
 * household-wide transactions), and those rows live forever, so every read
 * collapses to ONE row per score week:
 *   • the viewer's own row wins when present — the lazy-narrative write-back
 *     and the AI-opt-out check key off the row owner, so preferring the
 *     viewer keeps both on the viewer's own account;
 *   • otherwise the newest-written member row (`created_at` DESC).
 * "Previous" consumers (delta chips) therefore always compare across WEEKS —
 * never against a same-week row from another member, which is what the
 * pre-fix dashboard delta did whenever both members had a row (score_date
 * ties made "latest" unstable and "previous" the spouse's same-week row).
 *
 * Surfaces must not query `budget_health_scores` directly for display —
 * user-scoped reads show a household member a different number than the
 * dashboard (the 2026-07-10 dashboard-47 vs Progress-79 report).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export interface HouseholdScoreRow {
  /** Owner of the winning row — narrative write-back / opt-out key. */
  userId:     string;
  score:      number;
  /** Monday of the score week (YYYY-MM-DD, UTC). */
  scoreDate:  string;
  /** Components JSON exactly as stored — parse at the consumer. */
  components: string;
  narrative:  string | null;
  createdAt:  string;
}

/**
 * Collapse household score rows to one per score week. `rows` must be
 * ordered newest-first by (score_date DESC, created_at DESC) — the query in
 * getHouseholdScoreHistory guarantees it. Pure; exported for tests.
 */
export function dedupeScoreRowsByWeek(
  rows: HouseholdScoreRow[],
  viewerId: string,
): HouseholdScoreRow[] {
  const byWeek = new Map<string, HouseholdScoreRow>();
  for (const row of rows) {
    const kept = byWeek.get(row.scoreDate);
    if (!kept) {
      byWeek.set(row.scoreDate, row); // newest created_at — first seen wins
    } else if (kept.userId !== viewerId && row.userId === viewerId) {
      byWeek.set(row.scoreDate, row); // viewer's own row always wins the week
    }
  }
  // Map preserves first-insertion order, and rows arrive score_date DESC —
  // so values() is already newest-week-first.
  return [...byWeek.values()];
}

/**
 * Up to `weeks` deduped score weeks for the viewer's household, newest
 * first. `weeks * memberCount` rows are fetched so every returned week is
 * complete even when all members have a row.
 */
export async function getHouseholdScoreHistory(
  userId: string,
  env:    CompoundEnv,
  weeks:  number,
): Promise<HouseholdScoreRow[]> {
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT user_id, score, score_date, components, narrative, created_at
       FROM budget_health_scores
       WHERE ${sc.whereClause}
       ORDER BY score_date DESC, created_at DESC
       LIMIT ?`,
    )
    .bind(...sc.binds, weeks * Math.max(scope.userIds.length, 1))
    .all<{
      user_id:    string;
      score:      number;
      score_date: string;
      components: string;
      narrative:  string | null;
      created_at: string;
    }>();

  const rows: HouseholdScoreRow[] = (results ?? []).map((r) => ({
    userId:     r.user_id,
    score:      r.score,
    scoreDate:  r.score_date,
    components: r.components,
    narrative:  r.narrative,
    createdAt:  r.created_at,
  }));
  return dedupeScoreRowsByWeek(rows, userId).slice(0, weeks);
}
