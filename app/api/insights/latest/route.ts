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
import { ledgerForUser } from "@/lib/db/ledger";
import { unauthorized, rateLimited } from "@/lib/api-error";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { fallbackInsight } from "@/lib/ai/insights";
import { generateSpendingSummary } from "@/lib/ai/summaries";
import type { BiggestStress } from "@/schemas/domain/lifecycle";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import {
  WEEK_MS,
  fridayWeek,
  insightCacheKey,
  insightDismissedKey,
  type CachedInsight,
} from "@/lib/ai/insight-cache";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // Per-user limit — the KV cache shields most requests from the AI call,
  // but a cache miss followed by spam could still rack up inference cost.
  // 10/min is well above legitimate dashboard load. KV-backed (cross-isolate)
  // so the cap can't be multiplied by spreading requests across edge
  // locations; falls back to the per-isolate limiter where KV is unbound.
  const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;
  const rl = kvBinding
    ? await rateLimitKv(kvBinding, `insights-latest:${user.id}`, 10, 60_000)
    : rateLimit(`insights-latest:${user.id}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const week = fridayWeek();
  // Cache slot is keyed by household when the user is in one, so all
  // members share the same weekly insight and the AI cost is paid once
  // per household per week. Dismissal stays per-user (one person hiding
  // the card shouldn't hide it for everyone).
  const { householdId } = await getHouseholdKey(user.id, env);
  const insightScope = householdId ? `hh:${householdId}` : user.id;
  const cacheKey     = insightCacheKey(insightScope, week);
  const dismissedKey = insightDismissedKey(user.id, week);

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
  const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);
  const xSc = transferExclusionClause(transferIds);
  const [answers, { results }] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT monthly_take_home, biggest_stress
         FROM onboarding_answers WHERE user_id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{ monthly_take_home: number; biggest_stress: BiggestStress }>(),
    ledgerForUser(user.id, env)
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

  // Online-vs-in-store split (Plaid payment_channel, migration 0140) — same
  // 30-day window as topCategories. Best-effort; a failure just omits the
  // channelBreakdown context line rather than blocking the insight.
  const channelBreakdown = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT payment_channel, SUM(amount_cents) AS total_cents
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
       GROUP BY payment_channel`,
    )
    .bind(...txnSc.binds, since, ...xSc.binds)
    .all<{ payment_channel: string | null; total_cents: number }>()
    .then(({ results }) => {
      const online  = (results ?? []).find((r) => r.payment_channel === "online")?.total_cents ?? 0;
      const inStore = (results ?? []).find((r) => r.payment_channel === "in store")?.total_cents ?? 0;
      return (online + inStore) > 0
        ? { onlineDollars: online / 100, inStoreDollars: inStore / 100 }
        : undefined;
    })
    .catch(() => undefined);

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

  // No spending data yet (brand-new user, or no transactions in the last 30
  // days) → never call the model. The summary prompts instruct it to cite
  // specific numbers, so with empty input every generator (method-specific or
  // neutral) fabricates spending figures that look like real data — a
  // brand-new user would see "a bunch of numbers that aren't his". Serve the
  // honest deterministic fallback instead, and don't cache it so the real AI
  // insight kicks in as soon as transactions land.
  if (topCategories.length === 0) {
    const fallback = fallbackInsight(answers?.biggest_stress ?? null);
    return NextResponse.json({ ...fallback, generatedAt: new Date().toISOString(), dismissed });
  }

  // Method-aware (Sprint 3): routed to the user's budget method's summary
  // template; users without a method get the method-neutral generator.
  const generated = await generateSpendingSummary(env, user.id, {
    userId:               user.id,
    monthlyTakeHomeCents: answers?.monthly_take_home ?? null,
    biggestStress:        answers?.biggest_stress    ?? null,
    topCategories,
    channelBreakdown,
    variant:              "weekly",
  });

  if (generated) {
    // Method badge (AI-generated UI names its method): the summary router
    // already framed the text per-method; surface WHICH method on the card.
    const methodName = await getMethodPageContext(env, user.id)
      .then((ctx) => {
        const m = framedMethod(ctx);
        return m ? BUDGET_METHOD_INFO[m].name : null;
      })
      .catch(() => null);
    const payload: CachedInsight = {
      ...generated,
      generatedAt: new Date().toISOString(),
      methodName,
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
  const dismissedKey = insightDismissedKey(user.id, fridayWeek());

  // Match the insight cache TTL so the dismissal naturally clears with the week.
  await env.KV_CACHE.put(dismissedKey, "1", {
    expirationTtl: Math.floor((WEEK_MS + 86_400_000) / 1000),
  });
  return NextResponse.json({ dismissed: true });
}
