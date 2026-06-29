/**
 * Server-side seed reader for the dashboard <BudgetHealthScore /> card.
 *
 * Mirrors the query in GET /api/health-score/latest but NEVER generates the
 * AI narrative. Returns the full payload only when a score row exists AND its
 * narrative is already persisted (the common warm path after the first view
 * of the week). Returns null when there's no score yet OR the narrative hasn't
 * been generated — in both cases the dashboard leaves the client component to
 * fetch `/api/health-score/latest`, which is the only path allowed to spend
 * the AI call (and persist the narrative). This keeps Workers AI off the
 * dashboard's critical render path while removing the always-on round-trip.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { ScoreComponents } from "@/lib/health-score";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export interface HealthScorePayload {
  score:         number | null;
  previousScore: number | null;
  delta:         number | null;
  narrative:     string | null;
  components:    ScoreComponents | null;
  scoreDate:     string | null;
}

export async function getSeededHealthScore(
  userId: string,
  env:    CompoundEnv,
): Promise<HealthScorePayload | null> {
  try {
    // Household-shared scope: budgets + spend are shared, so the most recent
    // score from any member represents the household (matches the route).
    const scope = await getHouseholdReadScope(userId, env);
    const sc = householdScopeSql(scope, "user_id");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT score, score_date, components, narrative
         FROM budget_health_scores
         WHERE ${sc.whereClause}
         ORDER BY score_date DESC
         LIMIT 2`,
      )
      .bind(...sc.binds)
      .all<{ score: number; score_date: string; components: string; narrative: string | null }>();

    if (!results || results.length === 0) return null;
    const [latest, previous] = results;
    // Narrative not yet generated → defer to the client fetch. Seeding the
    // score without it would leave the narrative blank forever, since a
    // seeded card skips its mount fetch.
    if (!latest!.narrative) return null;

    return {
      score:         latest!.score,
      previousScore: previous?.score ?? null,
      delta:         previous ? latest!.score - previous.score : null,
      narrative:     latest!.narrative,
      components:    JSON.parse(latest!.components) as ScoreComponents,
      scoreDate:     latest!.score_date,
    };
  } catch {
    return null;
  }
}
