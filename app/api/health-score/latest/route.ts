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

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import type { ScoreComponents } from "@/lib/health-score";
import { getHouseholdReadScope } from "@/lib/household";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  // Budget Health Score is computed weekly per user, but since budgets +
  // spend are household-shared (migration 0010 + recurring/forecast changes),
  // every household member sees the same dashboard data. Show the most
  // recent score from any member as the household's representative score.
  const scope = await getHouseholdReadScope(user.id, env);
  const idsPh = scope.userIds.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT score, score_date, components, narrative
       FROM budget_health_scores
       WHERE user_id IN (${idsPh})
       ORDER BY score_date DESC
       LIMIT 2`,
    )
    .bind(...scope.userIds)
    .all<{
      score:      number;
      score_date: string;
      components: string;
      narrative:  string | null;
    }>();

  if (!results || results.length === 0) {
    return jsonPrivate({
      score:         null,
      previousScore: null,
      delta:         null,
      narrative:     null,
      components:    null,
      scoreDate:     null,
    }, { maxAge: 60, staleWhileRevalidate: 600 });
  }

  const [latest, previous] = results;
  const components: ScoreComponents = JSON.parse(latest!.components);

  // Health score updates weekly via cron. 10min fresh + 6hr stale is safe.
  return jsonPrivate({
    score:         latest!.score,
    previousScore: previous?.score ?? null,
    delta:         previous ? latest!.score - previous.score : null,
    narrative:     latest!.narrative,
    components,
    scoreDate:     latest!.score_date,
  }, { maxAge: 600, staleWhileRevalidate: 21600 });
}
