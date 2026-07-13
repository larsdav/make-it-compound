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
import { parseStoredComponents, type ScoreComponents, type ScoreExplanation } from "@/lib/health-score";
import { getHouseholdScoreHistory } from "@/lib/health-score-read";

export interface HealthScorePayload {
  score:         number | null;
  previousScore: number | null;
  delta:         number | null;
  narrative:     string | null;
  components:    ScoreComponents | null;
  /** Dollar-level facts behind the score — null on rows written before 2026-07-13. */
  explanation:   ScoreExplanation | null;
  scoreDate:     string | null;
}

export async function getSeededHealthScore(
  userId: string,
  env:    CompoundEnv,
): Promise<HealthScorePayload | null> {
  try {
    // Household-deduped history via the shared resolver (one row per week,
    // viewer's own row preferred) — identical to what the route serves, so a
    // seeded card and a client-fetched card can never disagree.
    const results = await getHouseholdScoreHistory(userId, env, 2);

    if (results.length === 0) return null;
    const [latest, previous] = results;
    // Narrative not yet generated → defer to the client fetch. Seeding the
    // score without it would leave the narrative blank forever, since a
    // seeded card skips its mount fetch.
    if (!latest!.narrative) return null;

    const { components, explanation } = parseStoredComponents(latest!.components);
    return {
      score:         latest!.score,
      previousScore: previous?.score ?? null,
      delta:         previous ? latest!.score - previous.score : null,
      narrative:     latest!.narrative,
      components,
      explanation,
      scoreDate:     latest!.scoreDate,
    };
  } catch {
    return null;
  }
}
