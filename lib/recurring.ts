/**
 * Recurring-merchant detection — KV-cached.
 *
 * The dashboard's "Due this month" section needs to know which merchants
 * recur monthly. Computing this means scanning the last 3 months of
 * positive transactions (~hundreds of rows for an active user) and
 * grouping by merchant×month. Doing it on every dashboard render adds
 * 100-300ms.
 *
 * Instead we cache the result in KV under `recurring:{userId}:{YYYY-MM}`
 * with a 25-hour TTL. The dashboard reads from KV first; on cache miss
 * we compute, cache, and return. The cache key is the current month so a
 * new month auto-invalidates without explicit eviction.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getRecurringOverridesForUser } from "@/lib/recurring-overrides";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isKnownVariableSpend, hasUnstableAmounts } from "@/lib/merchants/variable-spend";
import { getMonthBoundaries } from "@/lib/month-boundaries";

const TTL_SECONDS = 25 * 60 * 60;

export interface RecurringMerchant {
  merchant:     string;
  icon:         string;
  color:        string;
  typicalCents: number;
}

/** Detected month-over-month price hike on a recurring charge. */
export interface RecurringPriceChange {
  prevCents:   number;
  newCents:    number;
  deltaCents:  number;
  pctUp:       number;
}

/**
 * Richer recurring-merchant record used by the Forecast and Bills pages.
 * Includes the most common day-of-month so we can place bills on a calendar,
 * whether the charge has already posted this month, and 6-month frequency.
 */
export interface RecurringBill {
  merchant:         string;
  icon:             string;
  color:            string;
  category:         string;
  typicalCents:     number;
  typicalDay:       number;        // 1-31, most common day-of-month
  seenThisMonth:    boolean;       // already charged in current calendar month
  monthlyFrequency: number;        // fraction of last 6 months it appeared (0-1)
  /** Billing cadence in months. 1 = monthly (default), 3 = quarterly,
   *  12 = annual. Comes from the user's recurring_overrides table; null
   *  means "use detected default". Forecast uses this to skip months.
   *  When `frequencyDays` is set, this is `0` and callers should prefer
   *  the days field. */
  frequencyMonths:  number;
  /** Sub-monthly cadence in days — 7 = weekly, 14 = biweekly. Set from
   *  recurring_overrides.frequency_days; mutually exclusive with
   *  frequencyMonths. `null` when the cadence is monthly+. The /mo equivalent
   *  total = typicalCents × (30.4375 / frequencyDays). */
  frequencyDays:    number | null;
  /** YYYY-MM of the most recent observed charge — used as the anchor to
   *  decide which future months will see a charge given frequencyMonths.
   *  Without this, a quarterly bill might land on the wrong months. */
  anchorMonth:      string;
  /** YYYY-MM-DD of the most recent observed charge. */
  lastDate:         string;
  /** No charge observed within (expected cadence × 1.5) — likely cancelled
   *  or paused. Callers should hide stale bills from the calendar but
   *  still surface them as "review these" on the management surface. */
  stale:            boolean;
  /** Latest-month average is ≥10% AND ≥$1 above the median of the prior
   *  5 months. Null when there's not enough history (need ≥3 months with
   *  observations) or no change. */
  priceChange:      RecurringPriceChange | null;
  /** Plaid Enrich confidence boost: when true, the row was classified by
   *  Plaid into a category that strongly implies "recurring" (Streaming,
   *  Internet/Phone, Gym, etc). Used by the detector to lower the months-
   *  seen threshold from 3 to 2 — catches newer subs faster. */
  categorySuggestsRecurring: boolean;
  /** User-pinned expected charge amount in cents (migration 0034). `null`
   *  when no override is set; callers should fall back to `typicalCents`.
   *  When set, the subscription totals math and out-of-band detection use
   *  this value instead of the computed average. */
  expectedCents: number | null;
  /** Tolerance band around `expectedCents` as a percentage (e.g. 15 = ±15%).
   *  Defaulted in lib/recurring-overrides; `null` here only when there's
   *  no expected-amount override. */
  tolerancePct: number | null;
  /** True when the most recent observed charge falls outside
   *  `expectedCents × (1 ± tolerancePct/100)`. UI surfaces this as a
   *  badge so the user knows the actual charge diverged from what they
   *  expected. Always false when no expected-amount override is set. */
  amountOutOfBand: boolean;
}

/**
 * Category names that strongly imply a charge is a recurring subscription
 * or fixed bill. When a merchant's category is one of these AND it appears
 * in 2+ of the last 6 months, treat it as recurring (default threshold is
 * 3). Keep this list narrow — false positives here add noise to the bill
 * calendar and subscriptions page.
 *
 * Mapped from default-categories.ts. Users who renamed a category fall
 * back to the standard 3-of-6 threshold.
 */
const SUBSCRIPTION_LIKELY_CATEGORIES = new Set<string>([
  "Streaming",
  "Internet / Phone",
  "Gym",
  "Utilities",
  "Rent / Mortgage",
  "Health Insurance",
  "Car Payment",
]);

interface RecurringPayload {
  upcoming:   RecurringMerchant[];
  computedAt: string;
}

function monthKey(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Build a cache key prefix scoped to the household when the user is in
 * one, falling back to the user id for solo callers. Keeps two household
 * members sharing the same cache slot (so a member's first visit doesn't
 * recompute what the owner already computed) and is also what migrates
 * old per-user keys off the hot path — the new prefix doesn't match them.
 */
async function scopeKey(prefix: string, userId: string, env: CompoundEnv): Promise<string> {
  const { getHouseholdKey } = await import("@/lib/household");
  const { householdId } = await getHouseholdKey(userId, env);
  if (householdId) return `${prefix}:hh:${householdId}:${monthKey()}`;
  return `${prefix}:${userId}:${monthKey()}`;
}

/**
 * Bust every recurring-style cache for this user (and their household,
 * if any). Call after any mutation that could change which merchants
 * count as recurring — e.g. a manual re-categorization. Cheap; KV
 * deletes are fire-and-forget.
 *
 * Covers the current month only — the cache keys are month-scoped so
 * older months age out on their own at the 25h/4h TTL.
 */
export async function invalidateRecurringCaches(userId: string, env: CompoundEnv): Promise<void> {
  const keys = await Promise.all([
    scopeKey("recurring", userId, env),
    scopeKey("bills",     userId, env),
    scopeKey("income",    userId, env),
  ]);
  await Promise.all(keys.map((k) => env.KV_CACHE.delete(k)));
}

/**
 * Read-through cache. Returns the upcoming-recurring list for the user.
 * Safe to call from a server component on every render.
 */
export async function getRecurringForUser(
  userId: string,
  env:    CompoundEnv,
  timezone?: string | null,
): Promise<RecurringMerchant[]> {
  const key = await scopeKey("recurring", userId, env);
  const cached = await env.KV_CACHE.get(key);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as RecurringPayload;
      return parsed.upcoming;
    } catch {
      // fall through to recompute
    }
  }

  const upcoming = await computeRecurring(userId, env, timezone);
  await env.KV_CACHE.put(
    key,
    JSON.stringify({ upcoming, computedAt: new Date().toISOString() } satisfies RecurringPayload),
    { expirationTtl: TTL_SECONDS },
  );
  return upcoming;
}

/**
 * Pure compute path — exported so a future cron can pre-warm the cache
 * for active users instead of letting the first dashboard load pay the
 * cost.
 */
export async function computeRecurring(
  userId: string,
  env:    CompoundEnv,
  timezone?: string | null,
): Promise<RecurringMerchant[]> {
  const { monthStart, monthEnd } = getMonthBoundaries(timezone);

  // Last 3 prior months — that's what counts as "recurring".
  // Prior months use the same timezone so month boundaries stay consistent.
  const now = new Date();
  const tz = timezone ?? "UTC";
  const fmtCA = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" });
  const [curYear, curMonth] = fmtCA.format(now).split("-").map(Number) as [number, number];
  const priorMonths = Array.from({ length: 3 }, (_, i) => {
    const d = new Date(curYear, curMonth - 1 - (i + 1), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    const lastDay = new Date(yr, mo, 0).getDate();
    return {
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   `${yr}-${String(mo).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    };
  });
  const earliestStart = priorMonths[priorMonths.length - 1]!.start;

  const { getTransferCategoryIds, transferExclusionClause } = await import("@/lib/categories/system");
  const transferIds = await getTransferCategoryIds(userId, env);
  const excl = transferExclusionClause(transferIds);
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await env.DB_LEDGER
    .prepare(
      // LIMIT defends against a runaway scan for power users.
      // merchant_entity_id is preferred for grouping (stable across Plaid
      // description jitter); name/merchant_name remain as the display
      // string and as the fallback grouping key for pre-Enrich rows.
      `SELECT date, name, merchant_name, merchant_name_normalized,
              merchant_entity_id, amount_cents, category_id
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents > 0${excl.sql}
       ORDER BY date DESC LIMIT 1500`,
    )
    .bind(...sc.binds, earliestStart, ...excl.binds)
    .all<{
      date: string;
      name: string;
      merchant_name: string | null;
      merchant_name_normalized: string | null;
      merchant_entity_id: string | null;
      amount_cents: number;
      category_id: string | null;
    }>();

  // Hydrate category icon/color in one cross-DB lookup.
  const catIds = Array.from(new Set((txns ?? []).map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMeta = new Map<string, { icon: string; color: string }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; icon: string; color: string }>();
    for (const c of cats.results ?? []) catMeta.set(c.id, { icon: c.icon, color: c.color });
  }

  // Group key: prefer Plaid Enrich entity_id (stable across description
  // jitter — "AMZN MKTP US*1A2B3" and "*9X8Y7" collapse automatically),
  // fall back to the normalized merchant string for rows Enrich hasn't
  // yet seen. Display preserves the cleanest name we've seen: Enrich's
  // clean name > raw merchant_name > raw transaction name.
  function groupKey(t: { merchant_entity_id: string | null; merchant_name: string | null; name: string }): string | null {
    if (t.merchant_entity_id) return `ent:${t.merchant_entity_id}`;
    return normalizeMerchant(t.merchant_name || t.name) || null;
  }
  // normalizedKey is stored alongside the (possibly entity-based) grouping
  // key so the variable-spend gate and override sets — both keyed on the
  // normalized merchant string — still work uniformly.
  interface Agg { display: string; normalizedKey: string; months: Set<string>; totalCents: number; count: number; icon: string; color: string; amounts: number[] }
  const merchantAgg: Record<string, Agg> = {};
  for (const t of txns ?? []) {
    const key = groupKey(t);
    if (!key) continue;
    const raw = t.merchant_name_normalized || t.merchant_name || t.name;
    const normalized = normalizeMerchant(t.merchant_name || t.name) || raw.toUpperCase();
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const monthKey = t.date.slice(0, 7);
    if (!merchantAgg[key]) merchantAgg[key] = { display: raw, normalizedKey: normalized, months: new Set(), totalCents: 0, count: 0, icon: "", color: "", amounts: [] };
    const a = merchantAgg[key]!;
    a.months.add(monthKey);
    a.amounts.push(t.amount_cents);
    a.totalCents += t.amount_cents;
    a.count++;
    const meta = t.category_id ? catMeta.get(t.category_id) : undefined;
    if (meta) {
      if (!a.icon)  a.icon  = meta.icon;
      if (!a.color) a.color = meta.color;
    }
  }

  // Merchants already seen this month — those aren't "upcoming".
  // Keyed using the same logic as merchantAgg so the lookup matches.
  const seenThisMonth = new Set<string>();
  for (const t of txns ?? []) {
    if (t.date < monthStart || t.date > monthEnd) continue;
    const k = groupKey(t);
    if (k) seenThisMonth.add(k);
  }

  // User-controlled overrides — exclude merchants the heuristic mis-fires
  // on, include merchants the heuristic missed. Override sets are
  // pre-normalized by getRecurringOverridesForUser.
  const overrides = await getRecurringOverridesForUser(userId, env);

  // Variable-spend gate — see lib/merchants/variable-spend.ts. Skips
  // known retailers and merchants with wildly varying amounts (max/min >4).
  // Force-included merchants bypass the gate. Variable-spend check is
  // done on the normalized merchant string (the key the list uses) even
  // when grouping is entity-keyed — same Amazon collapse, just by a more
  // robust key.
  function isVariableSpend(data: Agg): boolean {
    if (overrides.forceIncludeSet.has(data.normalizedKey)) return false;
    return isKnownVariableSpend(data.normalizedKey) || hasUnstableAmounts(data.amounts);
  }

  const auto = Object.entries(merchantAgg)
    .filter(([key, data]) => data.months.size >= 2 && !seenThisMonth.has(key))
    .filter(([, data]) => !overrides.excludeSet.has(data.normalizedKey))
    .filter(([, data]) => !isVariableSpend(data));

  // Force-include any merchant marked by the user, as long as we have at
  // least one transaction for them in the lookback window AND it hasn't
  // already posted this month (matches the auto detector's "upcoming"
  // semantics for the dashboard).
  const forceIncluded = Object.entries(merchantAgg)
    .filter(([key, data]) => overrides.forceIncludeSet.has(data.normalizedKey)
      && data.count > 0
      && !seenThisMonth.has(key))
    .filter(([key]) => !auto.some(([k]) => k === key));

  return [...auto, ...forceIncluded]
    .map(([, data]) => ({
      merchant:     data.display,
      icon:         data.icon  || "🔄",
      color:        data.color || "#94a3b8",
      typicalCents: Math.round(data.totalCents / data.count),
    }))
    .sort((a, b) => b.typicalCents - a.typicalCents)
    .slice(0, 8);
}

// ── Bills / Forecast variant ─────────────────────────────────────────────────
// Covers 6 months of history (vs 3 for the dashboard), includes merchants
// already charged this month, and computes the typical day-of-month so
// the bill calendar can place each item on the right week/day.

// 25-hour cache — matches the dashboard `recurring:` TTL so the daily cron
// pre-warm (src/workers/fanout.ts runBillReminders) covers the full day and
// the user never pays the 6-month scan inline. Safe despite the longer window
// because every mutation that could change recurring detection
// (recategorization, override edits) calls invalidateRecurringCaches.
const BILLS_TTL_SECONDS = 25 * 60 * 60;

interface BillsPayload {
  bills:       RecurringBill[];
  computedAt:  string;
}

export async function getRecurringBillsForUser(
  userId: string,
  env:    CompoundEnv,
  timezone?: string | null,
): Promise<RecurringBill[]> {
  const key = await scopeKey("bills", userId, env);
  const cached = await env.KV_CACHE.get(key);
  if (cached) {
    try {
      return (JSON.parse(cached) as BillsPayload).bills;
    } catch { /* fall through */ }
  }

  const bills = await computeAllRecurring(userId, env, timezone);
  await env.KV_CACHE.put(
    key,
    JSON.stringify({ bills, computedAt: new Date().toISOString() } satisfies BillsPayload),
    { expirationTtl: BILLS_TTL_SECONDS },
  );
  return bills;
}

export async function computeAllRecurring(
  userId: string,
  env:    CompoundEnv,
  timezone?: string | null,
): Promise<RecurringBill[]> {
  const { monthStart, monthEnd } = getMonthBoundaries(timezone);

  // 6 prior months of history for a more reliable signal.
  const now = new Date();
  const tz = timezone ?? "UTC";
  const fmtCA = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" });
  const [curYear, curMonth] = fmtCA.format(now).split("-").map(Number) as [number, number];
  const priorMonths = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(curYear, curMonth - 1 - (i + 1), 1);
    const yr = d.getFullYear();
    const mo = d.getMonth() + 1;
    const lastDay = new Date(yr, mo, 0).getDate();
    return {
      key:   `${yr}-${String(mo).padStart(2, "0")}`,
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   `${yr}-${String(mo).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    };
  });
  const earliestStart = priorMonths[priorMonths.length - 1]!.start;

  const { getTransferCategoryIds: getTransferIds2, transferExclusionClause: excl2 } = await import("@/lib/categories/system");
  const transferIds2 = await getTransferIds2(userId, env);
  const ex2 = excl2(transferIds2);
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await env.DB_LEDGER
    .prepare(
      // merchant_entity_id is the canonical grouping key when Enrich has
      // classified the row; legacy rows fall back to normalized name.
      `SELECT date, name, merchant_name, merchant_name_normalized,
              merchant_entity_id, amount_cents, category_id
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents > 0${ex2.sql}
       ORDER BY date DESC LIMIT 2000`,
    )
    .bind(...sc.binds, earliestStart, ...ex2.binds)
    .all<{
      date: string;
      name: string;
      merchant_name: string | null;
      merchant_name_normalized: string | null;
      merchant_entity_id: string | null;
      amount_cents: number;
      category_id: string | null;
    }>();

  const catIds = Array.from(new Set((txns ?? []).map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMeta = new Map<string, { name: string; icon: string; color: string }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, name, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string; icon: string; color: string }>();
    for (const c of cats.results ?? []) catMeta.set(c.id, { name: c.name, icon: c.icon, color: c.color });
  }

  // Group by normalized merchant key; preserve a display string from
  // the most recent (first-encountered, since ORDER BY date DESC) raw
  // name so the bill calendar shows "Amazon" not "AMZN MKTP US".
  // amounts[] is kept so the variable-spend gate (hasUnstableAmounts)
  // can compare max/min spread per merchant. monthAmounts groups them
  // by YYYY-MM so priceChange detection can compare latest-month
  // average to the median of the prior 5 months.
  interface BillAgg {
    display:       string;
    normalizedKey: string;
    months:        Set<string>;
    days:          number[];
    amounts:       number[];
    monthAmounts:  Record<string, number[]>;
    lastDate:      string;
    totalCents:    number;
    count:         number;
    icon:          string;
    color:         string;
    category:      string;
  }
  const agg: Record<string, BillAgg> = {};

  // Group key prefers Enrich entity_id (jitter-immune); fall back to
  // normalized merchant string. normalizedKey is preserved on each agg
  // for the variable-spend gate + override sets, which key on the
  // string form.
  function billGroupKey(t: { merchant_entity_id: string | null; merchant_name: string | null; name: string }): string | null {
    if (t.merchant_entity_id) return `ent:${t.merchant_entity_id}`;
    return normalizeMerchant(t.merchant_name || t.name) || null;
  }

  for (const t of txns ?? []) {
    const key = billGroupKey(t);
    if (!key) continue;
    const raw = t.merchant_name_normalized || t.merchant_name || t.name;
    const normalized = normalizeMerchant(t.merchant_name || t.name) || raw.toUpperCase();
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const mk = t.date.slice(0, 7);
    const day = parseInt(t.date.slice(8, 10), 10);

    if (!agg[key]) agg[key] = { display: raw, normalizedKey: normalized, months: new Set(), days: [], amounts: [], monthAmounts: {}, lastDate: t.date, totalCents: 0, count: 0, icon: "", color: "", category: "Other" };
    const a = agg[key]!;
    a.months.add(mk);
    a.days.push(day);
    a.amounts.push(t.amount_cents);
    if (!a.monthAmounts[mk]) a.monthAmounts[mk] = [];
    a.monthAmounts[mk]!.push(t.amount_cents);
    if (t.date > a.lastDate) a.lastDate = t.date;
    a.totalCents += t.amount_cents;
    a.count++;
    const meta = t.category_id ? catMeta.get(t.category_id) : undefined;
    if (meta) {
      if (!a.icon)     a.icon     = meta.icon;
      if (!a.color)    a.color    = meta.color;
      if (!a.category || a.category === "Other") a.category = meta.name;
    }
  }

  // Count (not just presence) of charges in the current month, keyed the same
  // way as the aggregate. Some merchants charge multiple times per month under
  // one key (e.g. two insurance policies billed to "State Farm" on different
  // days). A boolean "seen" would mark the whole bill paid after the first
  // charge lands; counting lets us compare against the typical monthly count
  // below so a partially-charged merchant isn't shown as fully paid.
  const seenThisMonthCount = new Map<string, number>();
  for (const t of txns ?? []) {
    if (t.date < monthStart || t.date > monthEnd) continue;
    const k = billGroupKey(t);
    if (k) seenThisMonthCount.set(k, (seenThisMonthCount.get(k) ?? 0) + 1);
  }

  // Apply user overrides — drop excluded merchants, add force-included.
  // For non-monthly cadences (quarterly+), lower the months-seen
  // threshold because a true quarterly bill only appears 1-2x in any
  // rolling 6-month window — same goes for annual. Override keys are
  // pre-normalized by getRecurringOverridesForUser.
  //
  // Category-aware boost: when Plaid's PFC mapping (or the user) has put
  // the merchant in a category that strongly implies a recurring charge
  // — Streaming, Internet/Phone, Gym, Utilities, etc — drop the monthly
  // threshold from 3 to 2. Catches a brand-new Netflix sub on its second
  // month instead of waiting for a third. Variable-spend gate still
  // applies, so a one-off retailer can't sneak in via this path.
  const overrides = await getRecurringOverridesForUser(userId, env);
  function thresholdFor(data: BillAgg): number {
    const f = overrides.frequencyByMerchant.get(data.normalizedKey);
    if (f && f > 1) {
      if (f <= 3) return 2;                       // quarterly
      return 1;                                   // semi-annual / annual
    }
    // Monthly default — lowered to 2 for subscription-likely categories.
    return SUBSCRIPTION_LIKELY_CATEGORIES.has(data.category) ? 2 : 3;
  }

  // Variable-spend gate: skip retailers (Amazon, Walmart, Target, etc) and
  // any merchant whose per-charge amounts span >4x. These are shopping
  // patterns, not subscriptions — counting them inflates the forecast and
  // pollutes the bill calendar. Variable-spend list is keyed on the
  // normalized merchant string so we check that even when the group key
  // is entity-based.
  function isVariableSpend(data: BillAgg): boolean {
    if (overrides.forceIncludeSet.has(data.normalizedKey)) return false;
    return isKnownVariableSpend(data.normalizedKey) || hasUnstableAmounts(data.amounts);
  }

  const passedHeuristic = Object.entries(agg)
    .filter(([, data]) =>
      data.months.size >= thresholdFor(data)
      && !overrides.excludeSet.has(data.normalizedKey)
      && !isVariableSpend(data));

  const forced = Object.entries(agg)
    .filter(([, data]) => overrides.forceIncludeSet.has(data.normalizedKey) && data.count > 0)
    .filter(([key]) => !passedHeuristic.some(([k]) => k === key));

  const nowMs = now.getTime();
  return [...passedHeuristic, ...forced]
    .map(([key, data]) => {
      // Mode of day-of-month across all historical charges.
      const dayCounts: Record<number, number> = {};
      for (const d of data.days) dayCounts[d] = (dayCounts[d] ?? 0) + 1;
      const typicalDay = parseInt(
        Object.entries(dayCounts).sort(([, a], [, b]) => b - a)[0]?.[0] ?? "1",
        10,
      );
      // Overrides maps are keyed on normalized merchant strings (the form
      // /app/subscriptions writes from the UI), so look them up by
      // data.normalizedKey even when the agg's group key is entity-based.
      const frequencyDays   = overrides.frequencyDaysByMerchant.get(data.normalizedKey) ?? null;
      // If days is set, months is irrelevant — emit 0 so any callers still
      // doing `cents / frequencyMonths` blow up loudly instead of silently
      // mis-computing. The /app/subscriptions render checks frequencyDays first.
      const frequencyMonths = frequencyDays ? 0 : (overrides.frequencyByMerchant.get(data.normalizedKey) ?? 1);
      // Anchor = most recent observed month. Forecast uses this so a
      // quarterly bill last seen in July hits Oct/Jan/Apr next, not
      // every month in between.
      const sortedMonths = Array.from(data.months).sort();
      const anchorMonth  = sortedMonths[sortedMonths.length - 1] ?? "";

      // Stale = no charge in (expected gap × 1.5). Days-based cadences use
      // their own gap; months-based approximate at 30d/month. Generous
      // enough to absorb a slipped bill date, tight enough to flag a
      // genuine cancel. A bill with no observed lastDate (shouldn't happen
      // here since membership requires ≥1 charge) is treated as not stale.
      const daysSinceLast = data.lastDate
        ? Math.floor((nowMs - new Date(data.lastDate + "T00:00:00Z").getTime()) / 86_400_000)
        : 0;
      const expectedGapDays = frequencyDays ?? Math.max(frequencyMonths, 1) * 30;
      const snoozedUntil = overrides.staleSnoozedUntilByMerchant.get(data.normalizedKey);
      const todayIso = now.toISOString().slice(0, 10);
      const stale = daysSinceLast > expectedGapDays * 1.5
        && !(snoozedUntil && snoozedUntil > todayIso);

      // Price-hike detection: compare latest month's avg against the
      // median of the prior 5 months. Median over mean so a single weird
      // month doesn't inflate the baseline and hide a real hike.
      let priceChange: RecurringPriceChange | null = null;
      const sortedMonthKeys = Object.keys(data.monthAmounts).sort();
      if (sortedMonthKeys.length >= 3) {
        const latestKey  = sortedMonthKeys[sortedMonthKeys.length - 1]!;
        const latestAmts = data.monthAmounts[latestKey] ?? [];
        const latestAvg  = latestAmts.length > 0
          ? Math.round(latestAmts.reduce((s, a) => s + a, 0) / latestAmts.length)
          : 0;
        const priorAvgs = sortedMonthKeys
          .slice(0, -1)
          .slice(-5)
          .map((k) => {
            const amts = data.monthAmounts[k] ?? [];
            if (amts.length === 0) return null;
            return Math.round(amts.reduce((s, a) => s + a, 0) / amts.length);
          })
          .filter((x): x is number => x !== null)
          .sort((a, b) => a - b);
        if (priorAvgs.length >= 2 && latestAvg > 0) {
          const median = priorAvgs.length % 2 === 1
            ? priorAvgs[Math.floor(priorAvgs.length / 2)]!
            : Math.round((priorAvgs[priorAvgs.length / 2 - 1]! + priorAvgs[priorAvgs.length / 2]!) / 2);
          const deltaCents = latestAvg - median;
          const pctUp = median > 0 ? deltaCents / median : 0;
          if (deltaCents >= 100 && pctUp >= 0.1) {
            priceChange = { prevCents: median, newCents: latestAvg, deltaCents, pctUp };
          }
        }
      }

      // User-pinned expected amount (migration 0034). When set, compute
      // out-of-band against the latest single charge — the user asserted
      // "this charge should be $X", so even one drift is worth flagging.
      // Falls back to null/false when no override exists.
      const expectedOverride = overrides.expectedAmountByMerchant.get(data.normalizedKey);
      const expectedCents = expectedOverride?.expectedCents ?? null;
      const tolerancePct  = expectedOverride?.tolerancePct  ?? null;
      let amountOutOfBand = false;
      if (expectedOverride) {
        const latestKey  = sortedMonthKeys[sortedMonthKeys.length - 1];
        const latestAmts = latestKey ? (data.monthAmounts[latestKey] ?? []) : [];
        const latestCharge = latestAmts.length > 0 ? latestAmts[latestAmts.length - 1]! : null;
        if (latestCharge !== null) {
          const band = expectedOverride.expectedCents * (expectedOverride.tolerancePct / 100);
          const min  = expectedOverride.expectedCents - band;
          const max  = expectedOverride.expectedCents + band;
          amountOutOfBand = latestCharge < min || latestCharge > max;
        }
      }

      // "Seen this month" for the paid badge. For ordinary bills (one charge
      // per month) this is just "any charge landed". For merchants that
      // reliably charge multiple times per month under one key (e.g. two
      // policies billed to "State Farm"), a single charge shouldn't mark the
      // whole bill paid — compare the count seen this month against the typical
      // monthly count. Median over the months where it charged is robust to an
      // occasional skipped or double charge, so normal monthly bills (median 1)
      // keep the old behavior exactly.
      const monthlyCounts = Object.values(data.monthAmounts)
        .map((a) => a.length)
        .sort((a, b) => a - b);
      const medianMonthlyCount = monthlyCounts.length
        ? monthlyCounts[Math.floor((monthlyCounts.length - 1) / 2)]!
        : 1;
      const expectedPerMonth = Math.max(1, medianMonthlyCount);
      const seenCount = seenThisMonthCount.get(key) ?? 0;
      const seenThisMonth = expectedPerMonth > 1
        ? seenCount >= expectedPerMonth
        : seenCount > 0;

      return {
        merchant:         data.display,
        icon:             data.icon     || "🔄",
        color:            data.color    || "#94a3b8",
        category:         data.category || "Other",
        typicalCents:     Math.round(data.totalCents / data.count),
        typicalDay,
        seenThisMonth,
        monthlyFrequency: data.months.size / 6,
        frequencyMonths,
        frequencyDays,
        anchorMonth,
        lastDate:         data.lastDate,
        stale,
        priceChange,
        categorySuggestsRecurring: SUBSCRIPTION_LIKELY_CATEGORIES.has(data.category),
        expectedCents,
        tolerancePct,
        amountOutOfBand,
      } satisfies RecurringBill;
    })
    .sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);
}

// ── Recurring income variant ─────────────────────────────────────────────────
// Same approach as bills but scans negative-amount rows (deposits/payroll).
// Used by the Forecast page to add expected inflows to the running balance.

export interface RecurringIncome {
  source:        string;          // merchant_name or name on the deposit
  icon:          string;
  color:         string;
  typicalCents:  number;          // absolute value
  typicalDay:    number;          // 1-31
  seenThisMonth: boolean;
  monthlyFrequency: number;
  /** Pay cadence in months. Most W-2 salaries are monthly (1) or
   *  semi-monthly which still aggregates to monthly. Quarterly bonus
   *  / annual income lands when the user sets it via override. */
  frequencyMonths: number;
  /** Sub-monthly pay cadence in days — 7 = weekly, 14 = biweekly — auto-
   *  detected from the median gap between observed deposits. `null` when the
   *  cadence is monthly+. The forecast projects each paycheck on its real
   *  cadence so a biweekly earner isn't undercounted by ~50% (which happens
   *  if you model biweekly pay as a single monthly deposit). */
  frequencyDays:   number | null;
  anchorMonth:     string;
  /** YYYY-MM-DD of the most recent observed deposit (across the full window,
   *  including the current month) — the anchor the forecast steps forward
   *  from when `frequencyDays` is set. */
  lastDate:        string;
}

interface IncomePayload { income: RecurringIncome[]; computedAt: string }

// 25h — same rationale as BILLS_TTL_SECONDS (daily pre-warm + explicit
// invalidation on mutation).
const INCOME_TTL_SECONDS = 25 * 60 * 60;

export async function getRecurringIncomeForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<RecurringIncome[]> {
  const key = await scopeKey("income", userId, env);
  const cached = await env.KV_CACHE.get(key);
  if (cached) {
    try { return (JSON.parse(cached) as IncomePayload).income; } catch { /* fall through */ }
  }
  const income = await computeRecurringIncome(userId, env);
  await env.KV_CACHE.put(
    key,
    JSON.stringify({ income, computedAt: new Date().toISOString() } satisfies IncomePayload),
    { expirationTtl: INCOME_TTL_SECONDS },
  );
  return income;
}

export async function computeRecurringIncome(
  userId: string,
  env:    CompoundEnv,
): Promise<RecurringIncome[]> {
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);

  const priorMonths = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (i + 1), 1));
    const yr = d.getUTCFullYear();
    const mo = d.getUTCMonth() + 1;
    return {
      key:   `${yr}-${String(mo).padStart(2, "0")}`,
      start: `${yr}-${String(mo).padStart(2, "0")}-01`,
      end:   new Date(Date.UTC(yr, mo, 0)).toISOString().slice(0, 10),
    };
  });
  const earliestStart = priorMonths[priorMonths.length - 1]!.start;

  const { getTransferCategoryIds, transferExclusionClause } = await import("@/lib/categories/system");
  const transferIds = await getTransferCategoryIds(userId, env);
  const excl = transferExclusionClause(transferIds);
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await env.DB_LEDGER
    .prepare(
      `SELECT date, name, merchant_name, amount_cents, category_id
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents < 0${excl.sql}
       ORDER BY date DESC LIMIT 2000`,
    )
    .bind(...sc.binds, earliestStart, ...excl.binds)
    .all<{
      date: string;
      name: string;
      merchant_name: string | null;
      amount_cents: number;
      category_id: string | null;
    }>();

  const catIds = Array.from(new Set((txns ?? []).map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMeta = new Map<string, { icon: string; color: string }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; icon: string; color: string }>();
    for (const c of cats.results ?? []) catMeta.set(c.id, { icon: c.icon, color: c.color });
  }

  interface Agg { display: string; months: Set<string>; days: number[]; dates: string[]; totalAbs: number; count: number; icon: string; color: string }
  const agg: Record<string, Agg> = {};
  // Most-recent deposit date per merchant across the WHOLE window (incl. the
  // current month, which is excluded from the aggregate) — used as the
  // forecast's cadence anchor so biweekly pay projects from the latest check.
  const lastDateByKey = new Map<string, string>();
  for (const t of txns ?? []) {
    const raw = t.merchant_name || t.name;
    if (!raw) continue;
    const key = normalizeMerchant(raw);
    if (!key) continue;
    const prevLast = lastDateByKey.get(key);
    if (!prevLast || t.date > prevLast) lastDateByKey.set(key, t.date);
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const mk = t.date.slice(0, 7);
    const day = parseInt(t.date.slice(8, 10), 10);
    if (!agg[key]) agg[key] = { display: raw, months: new Set(), days: [], dates: [], totalAbs: 0, count: 0, icon: "", color: "" };
    const a = agg[key]!;
    a.months.add(mk);
    a.days.push(day);
    a.dates.push(t.date);
    a.totalAbs += Math.abs(t.amount_cents);
    a.count++;
    const meta = t.category_id ? catMeta.get(t.category_id) : undefined;
    if (meta) {
      if (!a.icon)  a.icon  = meta.icon;
      if (!a.color) a.color = meta.color;
    }
  }

  const seenThisMonthSet = new Set<string>();
  for (const t of txns ?? []) {
    if (t.date < monthStart || t.date > monthEnd) continue;
    const k = normalizeMerchant(t.merchant_name || t.name);
    if (k) seenThisMonthSet.add(k);
  }

  // Income overrides — same shape as bills (excludeSet rarely used here
  // but supported for parity; frequencyByMerchant covers quarterly bonus
  // or annual payouts). Override keys are pre-normalized.
  const overrides = await getRecurringOverridesForUser(userId, env);
  function incomeThreshold(key: string): number {
    const f = overrides.frequencyByMerchant.get(key);
    if (!f || f === 1) return 3;
    if (f <= 3)  return 2;
    return 1;
  }

  // Detect weekly / biweekly pay from the median gap between deposits. Returns
  // null for monthly+ cadence (gaps ~30d) or when there's too little data to
  // tell (<3 observations → can't form a reliable gap). A user override takes
  // precedence so a misdetected cadence can be corrected.
  function detectFrequencyDays(key: string, dates: string[]): number | null {
    const override = overrides.frequencyDaysByMerchant.get(key);
    if (override) return override;
    if (dates.length < 3) return null;
    const ms = [...dates].sort().map((d) => Date.parse(`${d}T00:00:00Z`));
    const gaps: number[] = [];
    for (let i = 1; i < ms.length; i++) gaps.push((ms[i]! - ms[i - 1]!) / 86_400_000);
    gaps.sort((a, b) => a - b);
    const mid = Math.floor(gaps.length / 2);
    const median = gaps.length % 2 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
    if (median <= 10) return 7;   // weekly
    if (median <= 20) return 14;  // biweekly / semi-monthly
    return null;                  // monthly or longer — handled by the calendar path
  }

  return Object.entries(agg)
    .filter(([key, data]) =>
      data.months.size >= incomeThreshold(key)
      && !overrides.excludeSet.has(key))
    .map(([key, data]) => {
      const dayCounts: Record<number, number> = {};
      for (const d of data.days) dayCounts[d] = (dayCounts[d] ?? 0) + 1;
      const typicalDay = parseInt(
        Object.entries(dayCounts).sort(([, a], [, b]) => b - a)[0]?.[0] ?? "1",
        10,
      );
      const frequencyDays   = detectFrequencyDays(key, data.dates);
      const frequencyMonths = frequencyDays ? 0 : (overrides.frequencyByMerchant.get(key) ?? 1);
      const sortedMonths    = Array.from(data.months).sort();
      const anchorMonth     = sortedMonths[sortedMonths.length - 1] ?? "";
      const sortedDates     = [...data.dates].sort();
      const lastDate        = lastDateByKey.get(key) ?? sortedDates[sortedDates.length - 1] ?? "";
      return {
        source:           data.display,
        icon:             data.icon  || "💰",
        color:            data.color || "#10b981",
        typicalCents:     Math.round(data.totalAbs / data.count),
        typicalDay,
        seenThisMonth:    seenThisMonthSet.has(key),
        monthlyFrequency: data.months.size / 6,
        frequencyMonths,
        frequencyDays,
        anchorMonth,
        lastDate,
      } satisfies RecurringIncome;
    })
    .sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);
}
