/**
 * GET /api/insights/latest
 *
 * Returns this week's personalized insight for the dashboard card. KV-cached
 * for 7 days keyed by ISO week, so the AI call costs once per user per week.
 * Dismissal state is stored in KV alongside.
 *
 *   • If KV has a cached insight → return it (no AI call).
 *   • If not → query last 30 days of category spend, call Workers AI,
 *     persist to KV with a 7-day TTL.
 *   • If AI fails → return a deterministic fallback, do NOT cache (so the
 *     next request retries).
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, rateLimited } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { generateInsight, fallbackInsight, type InsightType } from "@/lib/ai/insights";
import type { BiggestStress } from "@/schemas/domain/lifecycle";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Returns the date string of the most recent Friday on or before `d` (UTC),
 * e.g. "2026-05-29". Used as the KV cache discriminator so the insight and
 * dismissed flag both reset every Friday — matching the "See your next
 * insight Friday" message shown to users.
 */
function fridayWeek(d = new Date()): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // 0=Sun,1=Mon,...,5=Fri,6=Sat → days since last Friday: Fri=0, Sat=1, Sun=2, Mon=3, Tue=4, Wed=5, Thu=6
  const daysSinceFriday = (date.getUTCDay() + 2) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceFriday);
  return date.toISOString().slice(0, 10);
}

interface CachedInsight {
  insight:     string;
  insightType: InsightType;
  generatedAt: string;
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Per-user limit — the KV cache shields most requests from the AI call,
  // but a cache miss followed by spam could still rack up inference cost.
  // 10/min is well above legitimate dashboard load.
  const rl = rateLimit(`insights-latest:${user.id}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const env = await getEnvAsync();
  const week = fridayWeek();
  // Cache slot is keyed by household when the user is in one, so all
  // members share the same weekly insight and the AI cost is paid once
  // per household per week. Dismissal stays per-user (one person hiding
  // the card shouldn't hide it for everyone).
  const { householdId } = await getHouseholdKey(user.id, env);
  const insightScope = householdId ? `hh:${householdId}` : user.id;
  const cacheKey     = `insight:${insightScope}:${week}`;
  const dismissedKey = `insight_dismissed:${user.id}:${week}`;

  const [cachedRaw, dismissedRaw] = await Promise.all([
    env.KV_CACHE.get(cacheKey),
    env.KV_CACHE.get(dismissedKey),
  ]);
  const dismissed = dismissedRaw === "1";

  if (cachedRaw) {
    const cached = JSON.parse(cachedRaw) as CachedInsight;
    return NextResponse.json({ ...cached, dismissed });
  }

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const scope = await getHouseholdReadScope(user.id, env);
  const txnSc = householdScopeSql(scope, "user_id");
  const transferIds = await getTransferCategoryIds(user.id, env);
  const xSc = transferExclusionClause(transferIds);
  const [answers, { results }] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT monthly_take_home, biggest_stress
         FROM onboarding_answers WHERE user_id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{ monthly_take_home: number; biggest_stress: BiggestStress }>(),
    env.DB_LEDGER
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS total_cents
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
         GROUP BY category_id
         ORDER BY total_cents DESC
         LIMIT 5`,
      )
      .bind(...txnSc.binds, since, ...xSc.binds)
      .all<{ category_id: string | null; total_cents: number }>(),
  ]);

  let topCategories: Array<{ category: string; dollars: number }> = [];
  const catIds = (results ?? []).map((r) => r.category_id).filter((x): x is string => !!x);
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string }>();
    const nameById = new Map((cats.results ?? []).map((c) => [c.id, c.name]));
    topCategories = (results ?? [])
      .filter((r) => r.category_id && nameById.has(r.category_id))
      .map((r) => ({
        category: nameById.get(r.category_id!) ?? "Other",
        dollars:  Math.round(r.total_cents / 100),
      }));
  }

  const generated = await generateInsight(
    {
      userId:               user.id,
      monthlyTakeHomeCents: answers?.monthly_take_home ?? null,
      biggestStress:        answers?.biggest_stress    ?? null,
      topCategories,
      variant:              "weekly",
    },
    env,
  );

  if (generated) {
    const payload: CachedInsight = {
      ...generated,
      generatedAt: new Date().toISOString(),
    };
    // 7 days + 1 day grace so a slow-to-fire cron doesn't leave the card empty.
    await env.KV_CACHE.put(cacheKey, JSON.stringify(payload), {
      expirationTtl: Math.floor((WEEK_MS + 86_400_000) / 1000),
    });
    return NextResponse.json({ ...payload, dismissed });
  }

  const fallback = fallbackInsight(answers?.biggest_stress ?? null);
  return NextResponse.json({
    ...fallback,
    generatedAt: new Date().toISOString(),
    dismissed,
  });
}

export async function DELETE() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const dismissedKey = `insight_dismissed:${user.id}:${fridayWeek()}`;

  // Match the insight cache TTL so the dismissal naturally clears with the week.
  await env.KV_CACHE.put(dismissedKey, "1", {
    expirationTtl: Math.floor((WEEK_MS + 86_400_000) / 1000),
  });
  return NextResponse.json({ dismissed: true });
}
