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
import { fallbackNarrative, type ScoreComponents } from "@/lib/health-score";
import { generateHealthNarrative } from "@/lib/ai/health-narrative";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  // Budget Health Score is computed weekly per user, but since budgets +
  // spend are household-shared (migration 0010 + recurring/forecast changes),
  // every household member sees the same dashboard data. Show the most
  // recent score from any member as the household's representative score.
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT user_id, score, score_date, components, narrative
       FROM budget_health_scores
       WHERE ${sc.whereClause}
       ORDER BY score_date DESC
       LIMIT 2`,
    )
    .bind(...sc.binds)
    .all<{
      user_id:    string;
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

  // Lazy narrative: the weekly cron stores the score with narrative=NULL to
  // avoid generating a sentence for every scored user (most never open the
  // dashboard). Generate it here on first view, then persist it so repeat
  // reads — and the household's other members — reuse the same one. The AI
  // call only fires for users who actually look at their score.
  let narrative = latest!.narrative;
  if (!narrative) {
    // AI opt-out gates on the score row's OWNER (a household member may be
    // viewing) — the deterministic fallbackNarrative is persisted instead,
    // so the surface still renders.
    narrative = (await isAiOptedOut(latest!.user_id, env))
      ? fallbackNarrative(latest!.score)
      : await generateHealthNarrative(env, latest!.user_id, latest!.score, components);
    // Best-effort write-back. Scope by (user_id, score_date) of the row we
    // read so a concurrent cron re-run can't clobber the wrong week. If the
    // write loses a race the worst case is a second cheap regeneration.
    await env.DB_CORE
      .prepare(
        `UPDATE budget_health_scores SET narrative = ?
         WHERE user_id = ? AND score_date = ? AND narrative IS NULL`,
      )
      .bind(narrative, latest!.user_id, latest!.score_date)
      .run()
      .catch(() => { /* non-fatal — narrative still returned to the caller */ });
  }

  // Health score updates weekly via cron. 10min fresh + 6hr stale is safe.
  return jsonPrivate({
    score:         latest!.score,
    previousScore: previous?.score ?? null,
    delta:         previous ? latest!.score - previous.score : null,
    narrative,
    components,
    scoreDate:     latest!.score_date,
  }, { maxAge: 600, staleWhileRevalidate: 21600 });
}
