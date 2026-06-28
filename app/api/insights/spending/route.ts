/**
 * GET /api/insights/spending
 *
 * Deterministic spending insights for the mobile dashboard rail — current
 * month vs the trailing 3-month average, per category and per merchant,
 * computed server-side (no AI; /api/insights/latest stays the weekly AI
 * card). Household-scoped with the same transfer exclusion + profile-
 * timezone month boundaries as /api/mobile/dashboard. Returns at most 5
 * insights, biggest deltas first.
 *
 * Heuristics (thresholds chosen so a quiet month yields zero cards):
 *   • category_up / category_down — category's current-month net spend vs
 *     its 3-month average: |delta| ≥ $50 AND ≥ 30% of the average.
 *   • merchant_spike — largest single current-month charge at a merchant
 *     ≥ 3× that merchant's trailing average charge AND ≥ $50.
 *
 * KV-cached 6h per household scope — transaction writes don't bust it
 * (insights tolerate staleness; same convention as the mobile /api/* TTL
 * rule in CLAUDE.md's dashboard-aggregate contract).
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getMonthBoundaries } from "@/lib/month-boundaries";
import { logger } from "@/lib/log";
import type { SpendingInsightResponse, SpendingInsightsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.insights.spending" });

const CACHE_TTL_SECONDS = 6 * 60 * 60;
const MAX_INSIGHTS = 5;
const MIN_DELTA_CENTS = 50_00;
const MIN_DELTA_PCT = 0.3;
const MERCHANT_SPIKE_FACTOR = 3;

/** Whole-dollar display for insight copy — "$1,234" (cents dropped; insight
 *  deltas are ≥ $50 so sub-dollar precision is noise). */
function formatCents(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(Math.round(cents / 100));
}

interface TxnRow {
  date:          string;
  amount_cents:  number;
  category_id:   string | null;
  merchant_name: string | null;
}

function shiftMonthStart(monthStart: string, deltaMonths: number): string {
  const [y, m] = monthStart.split("-").map(Number) as [number, number];
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const [{ householdId }, scope, profileRow] = await Promise.all([
      getHouseholdKey(user.id, env),
      getHouseholdReadScope(user.id, env),
      env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>(),
    ]);
    const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);

    const { monthStart, monthEnd } = getMonthBoundaries(profileRow?.preferred_timezone);
    const insightScope = householdId ? `hh:${householdId}` : user.id;
    const cacheKey = `spending_insights:${insightScope}:${monthStart}`;

    const cached = await env.KV_CACHE.get(cacheKey).catch(() => null);
    if (cached) {
      try {
        return jsonPrivate(JSON.parse(cached) as SpendingInsightsResponse, { maxAge: 300 });
      } catch { /* recompute */ }
    }

    const windowStart = shiftMonthStart(monthStart, -3);
    const xSc = transferExclusionClause(transferIds);
    const tSc = householdScopeSql(scope, "user_id");

    const [txns, categories] = await Promise.all([
      ledgerForUser(user.id, env)
        .prepare(
          `SELECT date, amount_cents, category_id, merchant_name FROM transactions
           WHERE ${tSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`,
        )
        .bind(...tSc.binds, windowStart, monthEnd, ...xSc.binds)
        .all<TxnRow>(),
      getCategoriesForScope(scope.userIds, env),
    ]);

    const catById = new Map(categories.map((c) => [c.id, c]));
    const rows = (txns.results ?? []).filter(
      (t) => !t.category_id || !catById.get(t.category_id)?.is_income,
    );

    const currentByCat = new Map<string, number>();
    const priorByCat = new Map<string, number>();
    const currentMaxByMerchant = new Map<string, number>();
    const priorMerchantTotals = new Map<string, { total: number; count: number }>();

    for (const t of rows) {
      const isCurrent = t.date >= monthStart;
      if (t.category_id) {
        const map = isCurrent ? currentByCat : priorByCat;
        map.set(t.category_id, (map.get(t.category_id) ?? 0) + t.amount_cents);
      }
      if (t.merchant_name) {
        if (isCurrent) {
          const prev = currentMaxByMerchant.get(t.merchant_name) ?? 0;
          if (t.amount_cents > prev) currentMaxByMerchant.set(t.merchant_name, t.amount_cents);
        } else {
          const agg = priorMerchantTotals.get(t.merchant_name) ?? { total: 0, count: 0 };
          agg.total += t.amount_cents;
          agg.count += 1;
          priorMerchantTotals.set(t.merchant_name, agg);
        }
      }
    }

    const candidates: Array<SpendingInsightResponse & { weight: number }> = [];

    for (const [catId, current] of currentByCat) {
      const avg = Math.round((priorByCat.get(catId) ?? 0) / 3);
      if (avg < MIN_DELTA_CENTS) continue;
      const delta = current - avg;
      if (Math.abs(delta) < MIN_DELTA_CENTS || Math.abs(delta) < avg * MIN_DELTA_PCT) continue;
      const name = catById.get(catId)?.name ?? "a category";
      candidates.push(
        delta > 0
          ? {
              id:       `cat-up-${catId}`,
              kind:     "category_up",
              icon:     catById.get(catId)?.icon ?? "📈",
              headline: `${name} is running ${formatCents(delta)} hot`,
              body:     `You've spent ${formatCents(current)} on ${name} this month vs your usual ${formatCents(avg)}.`,
              weight:   Math.abs(delta),
            }
          : {
              id:       `cat-down-${catId}`,
              kind:     "category_down",
              icon:     catById.get(catId)?.icon ?? "📉",
              headline: `${name} is ${formatCents(-delta)} under usual`,
              body:     `${formatCents(current)} on ${name} so far this month — you typically spend ${formatCents(avg)}.`,
              weight:   Math.abs(delta) * 0.8, // wins rank slightly below warnings
            },
      );
    }

    for (const [merchant, maxCharge] of currentMaxByMerchant) {
      const prior = priorMerchantTotals.get(merchant);
      if (!prior || prior.count < 2) continue;
      const avgCharge = Math.round(prior.total / prior.count);
      if (maxCharge < MIN_DELTA_CENTS) continue;
      if (maxCharge < avgCharge * MERCHANT_SPIKE_FACTOR) continue;
      candidates.push({
        id:       `merchant-${merchant.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`,
        kind:     "merchant_spike",
        icon:     "⚡",
        headline: `Unusual charge at ${merchant}`,
        body:     `${formatCents(maxCharge)} vs your average ${formatCents(avgCharge)} there.`,
        weight:   maxCharge,
      });
    }

    const insights = candidates
      .sort((a, b) => b.weight - a.weight)
      .slice(0, MAX_INSIGHTS)
      .map(({ weight: _weight, ...rest }) => rest);

    const body = { insights } satisfies SpendingInsightsResponse;
    await env.KV_CACHE
      .put(cacheKey, JSON.stringify(body), { expirationTtl: CACHE_TTL_SECONDS })
      .catch(() => undefined);
    return jsonPrivate(body, { maxAge: 300 });
  } catch (err) {
    log.error("spending_insights_failed", { userId: user.id, err });
    return serverError();
  }
}
