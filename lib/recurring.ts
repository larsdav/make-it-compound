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

const TTL_SECONDS = 25 * 60 * 60;

export interface RecurringMerchant {
  merchant:     string;
  icon:         string;
  color:        string;
  typicalCents: number;
}

interface RecurringPayload {
  upcoming:   RecurringMerchant[];
  computedAt: string;
}

function monthKey(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Read-through cache. Returns the upcoming-recurring list for the user.
 * Safe to call from a server component on every render.
 */
export async function getRecurringForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<RecurringMerchant[]> {
  const key = `recurring:${userId}:${monthKey()}`;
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

  const { results: txns } = await env.DB_LEDGER
    .prepare(
      // LIMIT defends against a runaway scan for power users.
      `SELECT date, name, merchant_name, amount_cents, category_id
       FROM transactions
       WHERE user_id = ? AND date >= ? AND amount_cents > 0
       ORDER BY date DESC LIMIT 1500`,
    )
    .bind(userId, earliestStart)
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

  return Object.entries(merchantAgg)
    .filter(([merchant, data]) => data.months.size >= 2 && !seenThisMonth.has(merchant))
    .map(([merchant, data]) => ({
      merchant,
      icon:         data.icon  || "🔄",
      color:        data.color || "#94a3b8",
      typicalCents: Math.round(data.totalCents / data.count),
    }))
    .sort((a, b) => b.typicalCents - a.typicalCents)
    .slice(0, 8);
}
