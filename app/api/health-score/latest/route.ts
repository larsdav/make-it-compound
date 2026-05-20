/**
 * GET /api/health-score/latest
 *
 * Returns the most recent weekly Budget Health Score for the caller, plus
 * the delta from the previous week. Used by the dashboard
 * <BudgetHealthScore /> component.
 *
 * Returns 200 with score=null if the user has no score yet (new user, or
 * weekly cron hasn't run their first Monday yet).
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import type { ScoreComponents } from "@/lib/health-score";

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT score, score_date, components, narrative
       FROM budget_health_scores
       WHERE user_id = ?
       ORDER BY score_date DESC
       LIMIT 2`,
    )
    .bind(user.id)
    .all<{
      score:      number;
      score_date: string;
      components: string;
      narrative:  string | null;
    }>();

  if (!results || results.length === 0) {
    return NextResponse.json({
      score:         null,
      previousScore: null,
      delta:         null,
      narrative:     null,
      components:    null,
      scoreDate:     null,
    });
  }

  const [latest, previous] = results;
  const components: ScoreComponents = JSON.parse(latest!.components);

  return NextResponse.json({
    score:         latest!.score,
    previousScore: previous?.score ?? null,
    delta:         previous ? latest!.score - previous.score : null,
    narrative:     latest!.narrative,
    components,
    scoreDate:     latest!.score_date,
  });
}
