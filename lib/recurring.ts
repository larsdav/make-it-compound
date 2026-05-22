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

const TTL_SECONDS = 25 * 60 * 60;

export interface RecurringMerchant {
  merchant:     string;
  icon:         string;
  color:        string;
  typicalCents: number;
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
}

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
 * Read-through cache. Returns the upcoming-recurring list for the user.
 * Safe to call from a server component on every render.
 */
export async function getRecurringForUser(
  userId: string,
  env:    CompoundEnv,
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

  const upcoming = await computeRecurring(userId, env);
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
): Promise<RecurringMerchant[]> {
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);

  // Last 3 prior months — that's what counts as "recurring".
  const priorMonths = Array.from({ length: 3 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (i + 1), 1));
    const yr = d.getUTCFullYear();
    const mo = d.getUTCMonth() + 1;
    return {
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
      // LIMIT defends against a runaway scan for power users.
      `SELECT date, name, merchant_name, amount_cents, category_id
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents > 0${excl.sql}
       ORDER BY date DESC LIMIT 1500`,
    )
    .bind(...sc.binds, earliestStart, ...excl.binds)
    .all<{
      date: string;
      name: string;
      merchant_name: string | null;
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

  // Group by merchant — count months seen + accumulate amount.
  interface Agg { months: Set<string>; totalCents: number; count: number; icon: string; color: string }
  const merchantAgg: Record<string, Agg> = {};
  for (const t of txns ?? []) {
    const key = t.merchant_name || t.name;
    if (!key) continue;
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const monthKey = t.date.slice(0, 7);
    if (!merchantAgg[key]) merchantAgg[key] = { months: new Set(), totalCents: 0, count: 0, icon: "", color: "" };
    const a = merchantAgg[key]!;
    a.months.add(monthKey);
    a.totalCents += t.amount_cents;
    a.count++;
    const meta = t.category_id ? catMeta.get(t.category_id) : undefined;
    if (meta) {
      if (!a.icon)  a.icon  = meta.icon;
      if (!a.color) a.color = meta.color;
    }
  }

  // Merchants already seen this month — those aren't "upcoming".
  const seenThisMonth = new Set(
    (txns ?? [])
      .filter((t) => t.date >= monthStart && t.date <= monthEnd)
      .map((t) => t.merchant_name || t.name)
      .filter((x): x is string => !!x),
  );

  // User-controlled overrides — exclude merchants the heuristic mis-fires
  // on, include merchants the heuristic missed.
  const overrides = await getRecurringOverridesForUser(userId, env);

  const auto = Object.entries(merchantAgg)
    .filter(([merchant, data]) => data.months.size >= 2 && !seenThisMonth.has(merchant))
    .filter(([merchant]) => !overrides.excludeSet.has(merchant));

  // Force-include any merchant marked by the user, as long as we have at
  // least one transaction for them in the lookback window AND it hasn't
  // already posted this month (matches the auto detector's "upcoming"
  // semantics for the dashboard).
  const forceIncluded = Object.entries(merchantAgg)
    .filter(([merchant, data]) => overrides.forceIncludeSet.has(merchant)
      && data.count > 0
      && !seenThisMonth.has(merchant))
    .filter(([merchant]) => !auto.some(([m]) => m === merchant));

  return [...auto, ...forceIncluded]
    .map(([merchant, data]) => ({
      merchant,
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

const BILLS_TTL_SECONDS = 4 * 60 * 60; // 4-hour cache — longer window means changes land slower

interface BillsPayload {
  bills:       RecurringBill[];
  computedAt:  string;
}

export async function getRecurringBillsForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<RecurringBill[]> {
  const key = await scopeKey("bills", userId, env);
  const cached = await env.KV_CACHE.get(key);
  if (cached) {
    try {
      return (JSON.parse(cached) as BillsPayload).bills;
    } catch { /* fall through */ }
  }

  const bills = await computeAllRecurring(userId, env);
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
): Promise<RecurringBill[]> {
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);

  // 6 prior months of history for a more reliable signal.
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

  const { getTransferCategoryIds: getTransferIds2, transferExclusionClause: excl2 } = await import("@/lib/categories/system");
  const transferIds2 = await getTransferIds2(userId, env);
  const ex2 = excl2(transferIds2);
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await env.DB_LEDGER
    .prepare(
      `SELECT date, name, merchant_name, amount_cents, category_id
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents > 0${ex2.sql}
       ORDER BY date DESC LIMIT 2000`,
    )
    .bind(...sc.binds, earliestStart, ...ex2.binds)
    .all<{
      date: string;
      name: string;
      merchant_name: string | null;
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

  interface BillAgg {
    months:     Set<string>;
    days:       number[];
    totalCents: number;
    count:      number;
    icon:       string;
    color:      string;
    category:   string;
  }
  const agg: Record<string, BillAgg> = {};

  for (const t of txns ?? []) {
    const key = t.merchant_name || t.name;
    if (!key) continue;
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const mk = t.date.slice(0, 7);
    const day = parseInt(t.date.slice(8, 10), 10);

    if (!agg[key]) agg[key] = { months: new Set(), days: [], totalCents: 0, count: 0, icon: "", color: "", category: "Other" };
    const a = agg[key]!;
    a.months.add(mk);
    a.days.push(day);
    a.totalCents += t.amount_cents;
    a.count++;
    const meta = t.category_id ? catMeta.get(t.category_id) : undefined;
    if (meta) {
      if (!a.icon)     a.icon     = meta.icon;
      if (!a.color)    a.color    = meta.color;
      if (!a.category) a.category = meta.name;
    }
  }

  const seenThisMonthSet = new Set(
    (txns ?? [])
      .filter((t) => t.date >= monthStart && t.date <= monthEnd)
      .map((t) => t.merchant_name || t.name)
      .filter((x): x is string => !!x),
  );

  // Apply user overrides — drop excluded merchants, add force-included.
  const overrides = await getRecurringOverridesForUser(userId, env);

  const passedHeuristic = Object.entries(agg)
    .filter(([merchant, data]) => data.months.size >= 3 && !overrides.excludeSet.has(merchant));

  const forced = Object.entries(agg)
    .filter(([merchant, data]) => overrides.forceIncludeSet.has(merchant) && data.count > 0)
    .filter(([merchant]) => !passedHeuristic.some(([m]) => m === merchant));

  return [...passedHeuristic, ...forced]
    .map(([merchant, data]) => {
      // Mode of day-of-month across all historical charges.
      const dayCounts: Record<number, number> = {};
      for (const d of data.days) dayCounts[d] = (dayCounts[d] ?? 0) + 1;
      const typicalDay = parseInt(
        Object.entries(dayCounts).sort(([, a], [, b]) => b - a)[0]?.[0] ?? "1",
        10,
      );
      return {
        merchant,
        icon:             data.icon     || "🔄",
        color:            data.color    || "#94a3b8",
        category:         data.category || "Other",
        typicalCents:     Math.round(data.totalCents / data.count),
        typicalDay,
        seenThisMonth:    seenThisMonthSet.has(merchant),
        monthlyFrequency: data.months.size / 6,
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
}

interface IncomePayload { income: RecurringIncome[]; computedAt: string }

const INCOME_TTL_SECONDS = 4 * 60 * 60;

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

  interface Agg { months: Set<string>; days: number[]; totalAbs: number; count: number; icon: string; color: string }
  const agg: Record<string, Agg> = {};
  for (const t of txns ?? []) {
    const key = t.merchant_name || t.name;
    if (!key) continue;
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const mk = t.date.slice(0, 7);
    const day = parseInt(t.date.slice(8, 10), 10);
    if (!agg[key]) agg[key] = { months: new Set(), days: [], totalAbs: 0, count: 0, icon: "", color: "" };
    const a = agg[key]!;
    a.months.add(mk);
    a.days.push(day);
    a.totalAbs += Math.abs(t.amount_cents);
    a.count++;
    const meta = t.category_id ? catMeta.get(t.category_id) : undefined;
    if (meta) {
      if (!a.icon)  a.icon  = meta.icon;
      if (!a.color) a.color = meta.color;
    }
  }

  const seenThisMonthSet = new Set(
    (txns ?? [])
      .filter((t) => t.date >= monthStart && t.date <= monthEnd)
      .map((t) => t.merchant_name || t.name)
      .filter((x): x is string => !!x),
  );

  return Object.entries(agg)
    .filter(([, data]) => data.months.size >= 3)
    .map(([source, data]) => {
      const dayCounts: Record<number, number> = {};
      for (const d of data.days) dayCounts[d] = (dayCounts[d] ?? 0) + 1;
      const typicalDay = parseInt(
        Object.entries(dayCounts).sort(([, a], [, b]) => b - a)[0]?.[0] ?? "1",
        10,
      );
      return {
        source,
        icon:             data.icon  || "💰",
        color:            data.color || "#10b981",
        typicalCents:     Math.round(data.totalAbs / data.count),
        typicalDay,
        seenThisMonth:    seenThisMonthSet.has(source),
        monthlyFrequency: data.months.size / 6,
      } satisfies RecurringIncome;
    })
    .sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);
}
