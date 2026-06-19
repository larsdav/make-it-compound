/**
 * Shared cache-key + read helpers for the weekly dashboard insight.
 *
 * Used by BOTH the API route (GET/DELETE /api/insights/latest) and the
 * dashboard server render, so the KV keys are computed in exactly one place
 * and can't drift between the writer and the seed reader.
 *
 * The dashboard seeds <SpendingInsightCard /> with `getCachedInsight()` —
 * a pure KV read that NEVER triggers AI generation. On a cache miss it
 * returns null and the client component falls back to its own
 * `/api/insights/latest` fetch, which is the only path allowed to spend an
 * AI call. This keeps Workers AI off the dashboard's critical render path
 * while removing the always-on client round-trip on the warm path.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdKey } from "@/lib/household";
import type { InsightType } from "@/lib/ai/insights";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.insight-cache" });

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Date string of the most recent Friday on or before `d` (UTC), e.g.
 * "2026-05-29". The KV cache discriminator so the insight + dismissed flag
 * both reset every Friday — matching the "See your next insight Friday"
 * message shown to users.
 */
export function fridayWeek(d = new Date()): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // 0=Sun..5=Fri,6=Sat → days since last Friday: Fri=0, Sat=1, Sun=2, ...
  const daysSinceFriday = (date.getUTCDay() + 2) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceFriday);
  return date.toISOString().slice(0, 10);
}

/** KV key for the cached insight payload. Scoped by household when present
 *  so members share one weekly insight (AI cost paid once per household).
 *  `v2` (2026-06-18): bumped to abandon entries cached before the empty-data
 *  guard landed — those could hold fabricated spending numbers for users with
 *  no transaction history. Old `insight:<scope>:<week>` keys expire on TTL. */
export function insightCacheKey(scope: string, week: string): string {
  return `insight:v2:${scope}:${week}`;
}

/** KV key for the per-user dismissed flag (dismissal stays per-user even when
 *  the insight itself is household-scoped). */
export function insightDismissedKey(userId: string, week: string): string {
  return `insight_dismissed:${userId}:${week}`;
}

export interface CachedInsight {
  insight:     string;
  insightType: InsightType;
  generatedAt: string;
  /** Method badge (AI-generated UI names its method): methodology-neutral
   *  display name of the budget method the summary was framed with. Absent
   *  on payloads cached before 2026-06-12 and for users without a method. */
  methodName?: string | null;
}

export interface SeededInsight extends CachedInsight {
  dismissed: boolean;
}

/**
 * Read this week's already-cached insight for a user WITHOUT generating one.
 * Returns null when nothing is cached yet — the caller (dashboard) then
 * leaves the client component to fetch + generate. Resolving the household
 * scope is one cheap indexed read; both KV gets run in parallel.
 */
export async function getCachedInsight(
  userId: string,
  env:    CompoundEnv,
): Promise<SeededInsight | null> {
  try {
    const week = fridayWeek();
    const { householdId } = await getHouseholdKey(userId, env);
    const scope = householdId ? `hh:${householdId}` : userId;
    const [cachedRaw, dismissedRaw] = await Promise.all([
      env.KV_CACHE.get(insightCacheKey(scope, week)),
      env.KV_CACHE.get(insightDismissedKey(userId, week)),
    ]);
    if (!cachedRaw) {
      log.debug("insight_cache_miss", { userId, scope, week });
      return null;
    }
    const cached = JSON.parse(cachedRaw) as CachedInsight;
    log.debug("insight_cache_hit", { userId, scope, week, insightType: cached.insightType, dismissed: dismissedRaw === "1" });
    return { ...cached, dismissed: dismissedRaw === "1" };
  } catch {
    // Any failure (KV hiccup, malformed JSON) → fall back to the client fetch.
    return null;
  }
}
