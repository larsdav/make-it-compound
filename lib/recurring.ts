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
import { ledgerForUser } from "@/lib/db/ledger";
import { getRecurringOverridesForUser } from "@/lib/recurring-overrides";
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isKnownVariableSpend, hasUnstableAmounts } from "@/lib/merchants/variable-spend";
import { getMonthBoundaries } from "@/lib/month-boundaries";

// ── Plaid recurring stream types ─────────────────────────────────────────────

export interface PlaidRecurringStream {
  plaid_stream_id:     string;
  stream_type:         "inflow" | "outflow";
  merchant_name:       string | null;
  description:         string;
  status:              string;   // MATURE | EARLY_DETECTION | UNKNOWN | TOMBSTONED
  frequency:           string;   // WEEKLY | BIWEEKLY | SEMI_MONTHLY | MONTHLY | ANNUALLY | UNKNOWN
  average_amount_cents: number;
  last_amount_cents:   number;
  pfc_primary:         string | null;
  pfc_detailed:        string | null;
  merchant_entity_id:  string | null;
  first_date:          string | null;
  last_date:           string | null;
}

/**
 * Compound Plus gate for loadPlaidStreams (2026-07-10). Bank-powered
 * recurring/bill-stream enrichment (exact next-charge dates, "looks
 * cancelled" signals) is a Plus feature, mirroring the sync-side gate in
 * lib/plaid/recurring.ts syncRecurringStreams — see that file's header for
 * the full rationale, including why a Plus→Base downgrade must not keep
 * surfacing previously-synced streams as authoritative.
 *
 * isPlusTier (lib/billing/tier.ts) already fails CLOSED (→ base) on its own
 * internal D1/KV read errors, so in ordinary operation this helper's own
 * try/catch never fires. It exists to make the direction explicit for the
 * one case that could still throw (e.g. the dynamic import itself): unlike
 * the BILLABLE sync-side gate — which fails closed because that path spends
 * real Plaid $ — a read-only merge fails OPEN (keeps the merge) on an
 * unexpected error, favoring feature availability over strictness.
 */
async function isEligibleForStreamMerge(userId: string, env: CompoundEnv): Promise<boolean> {
  try {
    const { isPlusTier } = await import("@/lib/billing/tier");
    return await isPlusTier(userId, env);
  } catch {
    return true;
  }
}

/**
 * Load LIVE Plaid recurring streams for a user: non-TOMBSTONED and not
 * flagged `is_active = 0`. Plaid's `status` is detection confidence, not
 * liveness — a finished stream (loan paid off, subscription ended) stays
 * MATURE forever with `is_active: false`, so filtering on status alone let
 * dead streams into the money math (the $20,756 loan-payoff-as-upcoming-bill
 * incident, 2026-07-09). `is_active IS NULL` (pre-0124 rows without the raw
 * payload) is treated as active — same behavior as before the column existed.
 * Returns empty array when the recurring_streams table doesn't exist yet
 * (pre-migration) so callers degrade gracefully to heuristic-only mode.
 *
 * Also returns empty for a base-tier user (see isEligibleForStreamMerge) —
 * the single choke point for all three enrich* callers below, so gating here
 * covers the dashboard-upcoming, bills/forecast, AND income variants without
 * duplicating the check three times. Checked ONCE per call, and each of the
 * three computations that reach here is itself KV-cached ~daily, so this adds
 * at most one extra tier lookup per user per day per computation — itself
 * usually a cache hit against the gate-cache KV, not a fresh D1 read.
 */
async function loadPlaidStreams(userId: string, env: CompoundEnv): Promise<PlaidRecurringStream[]> {
  if (!(await isEligibleForStreamMerge(userId, env))) return [];

  try {
    const { results } = await ledgerForUser(userId, env)
      .prepare(
        `SELECT plaid_stream_id, stream_type, merchant_name, description,
                status, frequency, average_amount_cents, last_amount_cents,
                pfc_primary, pfc_detailed, merchant_entity_id, first_date, last_date
         FROM recurring_streams
         WHERE user_id = ? AND status != 'TOMBSTONED'
           AND (is_active IS NULL OR is_active != 0)
         ORDER BY average_amount_cents DESC`,
      )
      .bind(userId)
      .all<PlaidRecurringStream>();
    return results ?? [];
  } catch {
    // Table doesn't exist yet — migration not applied. Degrade silently.
    return [];
  }
}

/**
 * True when the stream's last observed charge is older than 1.5× its expected
 * cadence — a dead/paused stream Plaid hasn't flagged inactive (yet). Plaid's
 * `is_active` can lag reality, so money-math paths (dashboard upcoming bills →
 * Safe-to-Spend, expected recurring income) must ALSO skip gap-stale streams;
 * the bills/forecast variant instead surfaces them with `stale: true` so the
 * subscriptions page can offer a review. Single source of the gap math — keep
 * the bills variant on this helper so the two paths can't drift.
 */
function isStreamGapStale(s: PlaidRecurringStream, now: Date): boolean {
  if (!s.last_date) return false;
  const lastMs = new Date(s.last_date + "T00:00:00Z").getTime();
  if (!Number.isFinite(lastMs)) return false;
  const daysSinceLast = Math.floor((now.getTime() - lastMs) / 86_400_000);
  const { frequencyMonths, frequencyDays } = plaidFrequencyToFields(s.frequency);
  const expectedGapDays = frequencyDays ?? Math.max(frequencyMonths, 1) * 30;
  return daysSinceLast >= expectedGapDays * 1.5;
}

/**
 * Convert a Plaid frequency string to frequencyMonths / frequencyDays
 * in the same shape lib/recurring.ts uses on RecurringBill.
 */
function plaidFrequencyToFields(freq: string): { frequencyMonths: number; frequencyDays: number | null } {
  switch (freq) {
    case "WEEKLY":       return { frequencyMonths: 0, frequencyDays: 7 };
    case "BIWEEKLY":     return { frequencyMonths: 0, frequencyDays: 14 };
    case "SEMI_MONTHLY": return { frequencyMonths: 0, frequencyDays: 15 };
    case "MONTHLY":      return { frequencyMonths: 1, frequencyDays: null };
    case "ANNUALLY":     return { frequencyMonths: 12, frequencyDays: null };
    default:             return { frequencyMonths: 1, frequencyDays: null };
  }
}

/**
 * Map a Plaid PFC primary category to one of our SUBSCRIPTION_LIKELY_CATEGORIES
 * names so the enriched bill gets the right `categorySuggestsRecurring` flag.
 */
const PFC_TO_SUBSCRIPTION_CATEGORY: Record<string, string> = {
  "RENT_AND_UTILITIES":       "Utilities",
  "LOAN_PAYMENTS":            "Car Payment",
  "GENERAL_SERVICES":         "Streaming",
  "ENTERTAINMENT":            "Streaming",
  "PERSONAL_CARE":            "Gym",
  "MEDICAL":                  "Health Insurance",
};

function pfcToCategory(pfcPrimary: string | null): string {
  if (!pfcPrimary) return "Other";
  return PFC_TO_SUBSCRIPTION_CATEGORY[pfcPrimary] ?? "Other";
}

/**
 * Display name for a Plaid stream. Plaid frequently returns an EMPTY-STRING
 * merchant_name (not null) for transfers and fee streams, so `??` won't fall
 * back — use `||` and trim, then description, then a generic last resort so a
 * bill never renders with a blank title.
 */
function streamDisplayName(s: PlaidRecurringStream): string {
  const m = s.merchant_name?.trim();
  if (m) return m;
  const d = s.description?.trim();
  if (d) return d;
  return "Recurring charge";
}

/**
 * Insert a stream into an index map, keeping the FRESHER stream (later
 * last_date wins) when a key collides. Collisions are real: re-linking a
 * bank issues a NEW Plaid Item with new stream ids while the merchant (and
 * entity id) stays the same, so until cleanup runs a dead twin and the live
 * stream coexist. Last-write-wins made the overlay amount an arbitrary
 * function of SQL row order — the 2026-07-13 "YouTube shows the old rate"
 * bug, where the heuristic bill matched the dead twin's stale last_amount
 * while the live stream appended as a duplicate row.
 */
function indexStreamPreferFresher(
  map: Map<string, PlaidRecurringStream>,
  key: string,
  s:   PlaidRecurringStream,
): void {
  const existing = map.get(key);
  if (!existing || (s.last_date ?? "") > (existing.last_date ?? "")) map.set(key, s);
}

/**
 * Plaid PFC primaries that mean "this is a money transfer, not a bill or
 * income." The heuristic excludes transfers via transferExclusionClause; the
 * Plaid-stream "add missed" paths must do the same or transfers (brokerage
 * MoneyLink, Venmo, bank-to-bank) leak in as fake subscriptions/income.
 */
const TRANSFER_PFC_PRIMARIES = new Set(["TRANSFER_IN", "TRANSFER_OUT"]);
function isTransferStream(s: PlaidRecurringStream): boolean {
  return !!s.pfc_primary && TRANSFER_PFC_PRIMARIES.has(s.pfc_primary);
}

const TTL_SECONDS = 25 * 60 * 60;

export interface RecurringMerchant {
  merchant:     string;
  icon:         string;
  color:        string;
  typicalCents: number;
  /** Plaid Enrich merchant logo (transactions.merchant_logo_url) — most
   *  recent non-null across the group's charges. Rendered via MerchantAvatar
   *  with the category emoji as fallback, matching the transactions page.
   *  Optional: absent on KV payloads written before this field existed and
   *  on stream-appended rows (recurring_streams carries no logo). */
  logoUrl?:     string | null;
  /** Normalized raw-merchant grouping key when the group was name-keyed
   *  (normalizeMerchant of the raw Plaid merchant_name). Used as a fallback
   *  when matching Plaid streams, whose merchant_name is the raw-side string —
   *  Enrich's brand display (`merchant`) can diverge from it (the 2026-07-13
   *  "CPS Energy" duplicate-row bug). Optional: absent on stored payloads
   *  written before this field existed. */
  groupNameKey?: string | null;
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
  /** Plaid Enrich entity id for this bill, when grouping was entity-keyed.
   *  Used to match against Plaid recurring streams by the jitter-immune key
   *  rather than normalized merchant name. Null for name-grouped bills. */
  merchantEntityId: string | null;
  /** Plaid recurring-stream confidence when a stream matched this bill:
   *  'MATURE' (high confidence) | 'EARLY_DETECTION' (recently spotted) |
   *  'UNKNOWN'. Null when no Plaid stream matched — i.e. heuristic-only. */
  plaidStatus: "MATURE" | "EARLY_DETECTION" | "UNKNOWN" | null;
  /** Plaid Enrich merchant logo (transactions.merchant_logo_url) — most
   *  recent non-null across the group's charges. Rendered via MerchantAvatar
   *  with the category emoji as fallback, matching the transactions page.
   *  Optional: absent on KV payloads written before this field existed and
   *  null on stream-appended rows (recurring_streams carries no logo). */
  logoUrl?: string | null;
  /** Normalized raw-merchant grouping key when the group was name-keyed
   *  (normalizeMerchant of the raw Plaid merchant_name); null when the group
   *  was entity-keyed. Fallback key for Plaid-stream matching: stream
   *  merchant_name is the raw-side string, so when Enrich's brand display
   *  (`merchant`) diverges from it, matching by display alone fails and the
   *  stream appends a duplicate row (the 2026-07-13 "CPS Energy" bug).
   *  Optional: absent on KV payloads written before this field existed.
   *  Internal to lib/recurring matching — not part of any REST response. */
  groupNameKey?: string | null;
}

/** Days in a calendar month (averaged) — days→monthly cadence conversion. */
export const DAYS_PER_MONTH = 30.4375;

/**
 * Monthly-equivalent cost for a recurring charge, in cents. Days-based cadence
 * (weekly/biweekly) scales by 30.4375/days; months-based scales by 1/months.
 * A user-pinned `expectedCents` wins over the detected `typicalCents` average.
 *
 * Single source of truth for the cadence math: the subscriptions page rollup,
 * the monthly-report "safe to spend" estimate, and any other recurring total
 * must use THIS so they can't drift. Accepts the minimal shape the math needs
 * (a subset of RecurringBill) so callers can pass either a full bill or a
 * re-priced variant.
 */
export function recurringMonthlyEquivalentCents(charge: {
  typicalCents:    number;
  expectedCents:   number | null;
  frequencyMonths: number;
  frequencyDays:   number | null;
}): number {
  const baseCents = charge.expectedCents ?? charge.typicalCents;
  if (charge.frequencyDays && charge.frequencyDays > 0) {
    return Math.round(baseCents * (DAYS_PER_MONTH / charge.frequencyDays));
  }
  const months = charge.frequencyMonths > 0 ? charge.frequencyMonths : 1;
  return Math.round(baseCents / months);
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
 *
 * FROZEN (Plaid recurring is live): this is a HEURISTIC-ONLY backstop for
 * accounts that don't yet have Plaid streams (new signups, freshly-linked
 * banks, the ~180-day warmup). For stream-backed accounts, a MATURE stream
 * already marks the bill subscription-likely — so do NOT keep expanding this
 * list to chase missed subs; the right fix there is stream coverage, not more
 * category hacks. See CLAUDE.md "Recurring Transactions" + [[ai-features...]].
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
 *
 * Accepts an optional pre-resolved `scope` so a caller that already has one
 * (invalidateRecurringCaches resolves it once up front for all four keys)
 * skips a redundant getHouseholdReadScope round trip. Omitted → resolves its
 * own via the same (React.cache-wrapped) helper — every read-through cache
 * getter below still calls this with no scope, unchanged.
 */
async function scopeKey(
  prefix: string,
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
): Promise<string> {
  const householdId = scope
    ? scope.householdId
    : (await getHouseholdReadScope(userId, env)).householdId;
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
  // Resolve the household scope ONCE and thread it through every call below.
  // Before this, the four scopeKey() calls each independently re-resolved
  // getHouseholdReadScope, and invalidateDashboardAggCaches +
  // invalidateWealthBuildingCaches each resolved it a fifth and sixth time —
  // on a cold scope cache, up to six redundant KV/D1 lookups (and six
  // redundant re-puts) for the identical answer, on a function that fires on
  // ~every transaction-write request/sync. Net after this change: one scope
  // resolution, the same set of deletes.
  const scope = await getHouseholdReadScope(userId, env);
  const keys = await Promise.all([
    scopeKey("recurring",        userId, env, scope),
    scopeKey("bills",            userId, env, scope),
    scopeKey("income",           userId, env, scope),
    scopeKey("recurring-badges", userId, env, scope),
  ]);
  // The dashboard cash-flow / prev-3-month aggregates are the same shape of
  // transaction-derived, household-scoped, month-keyed ledger cache, so every
  // write path that busts the recurring caches must bust those too. Folded in
  // here to keep ONE invalidation contract for all transaction-derived
  // dashboard caches (see lib/dashboard-agg-cache.ts).
  const { invalidateDashboardAggCaches } = await import("@/lib/dashboard-agg-cache");
  const { invalidateWealthBuildingCaches } = await import("@/lib/wealth-building");
  await Promise.all([
    ...keys.map((k) => env.KV_CACHE.delete(k)),
    invalidateDashboardAggCaches(userId, env, scope),
    invalidateWealthBuildingCaches(userId, env, scope),
  ]);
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
 * Read-through cache for the transactions page's "Recurring" row badge:
 * lowercase merchant keys where the same (merchant, dollar-amount) pair
 * appeared in 2+ distinct calendar months over the last ~3 months. This
 * used to be an inline 1,000-row ledger scan + bucketing pass on EVERY
 * transactions-page render; the result only changes when transactions
 * change, so it lives in the recurring KV family (household-scoped,
 * month-keyed, busted by invalidateRecurringCaches).
 */
export async function getRecurringMerchantBadges(
  userId: string,
  env:    CompoundEnv,
): Promise<string[]> {
  const key = await scopeKey("recurring-badges", userId, env);
  const cached = await env.KV_CACHE.get(key);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as { merchants: string[] };
      if (Array.isArray(parsed.merchants)) return parsed.merchants;
    } catch {
      // fall through to recompute
    }
  }

  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");
  const now = new Date();
  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1)
    .toISOString().split("T")[0]!;

  // LIMIT 1000 to defend against blow-up on large users — the detector only
  // needs distinct merchant×month tuples and a few thousand rows is plenty
  // even for a heavy spender.
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT name, merchant_name, amount_cents, date FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents > 0
       ORDER BY date DESC LIMIT 1000`,
    )
    .bind(...sc.binds, threeMonthsAgo)
    .all<{ name: string; merchant_name: string | null; amount_cents: number; date: string }>();

  // Recurring = same merchant AND approximately same amount in 2+ different
  // calendar months. Merchant-alone was too permissive (3 trips to the same
  // grocery store in different months flagged everything as recurring). The
  // amount bucket is the dollar amount rounded down — a $9.99 sub that ticks
  // to $10.00 once still groups together.
  const buckets: Record<string, Set<string>> = {};
  for (const t of results ?? []) {
    // Defensive: legacy or partially-synced rows can have both merchant_name
    // AND name as null — skip those rows.
    const merchant = (t.merchant_name ?? t.name ?? "").toLowerCase().trim();
    if (!merchant) continue;
    const dollars = Math.floor(t.amount_cents / 100);
    const bucketKey = `${merchant}|${dollars}`;
    const mo = t.date.slice(0, 7);
    (buckets[bucketKey] ??= new Set()).add(mo);
  }
  // A merchant is recurring if ANY (merchant, amount) bucket of that merchant
  // appears in 2+ months. The merchant stays the marker so the UI badge logic
  // (matches by merchant lowercase) is unchanged.
  const merchants = new Set<string>();
  for (const [bucketKey, months] of Object.entries(buckets)) {
    if (months.size < 2) continue;
    merchants.add(bucketKey.split("|")[0]!);
  }
  const list = Array.from(merchants);

  await env.KV_CACHE.put(key, JSON.stringify({ merchants: list }), { expirationTtl: TTL_SECONDS });
  return list;
}

/**
 * Pick a merchant group's display name as the MOST FREQUENT raw name seen
 * across its transactions (ties → most recently seen, since aggregation
 * scans date-DESC and Object.entries preserves insertion order). "Newest
 * row wins" was the old rule, which let a single Plaid-Enrich mislabel on
 * the latest charge rename the whole group — flipping the override key and
 * breaking name-based stream dedup (the 2026-07-13 "CPS Energy" duplicate:
 * one CenterPoint charge enriched as the wrong brand became the row name,
 * so the correctly-named Plaid stream appended a second row).
 */
function pickDisplayName(nameCounts: Record<string, number>): string {
  let best = "";
  let bestCount = 0;
  for (const [name, count] of Object.entries(nameCounts)) {
    if (count > bestCount) { best = name; bestCount = count; }
  }
  return best;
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

  const { cashflowExclusionClauseForUsers } = await import("@/lib/categories/system");
  const scope = await getHouseholdReadScope(userId, env);
  // Household transfer+reward exclusion (canonical helper) — matches the
  // household-scoped scan + the household-keyed cache.
  const excl = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await ledgerForUser(userId, env)
    .prepare(
      // LIMIT defends against a runaway scan for power users.
      // merchant_entity_id is preferred for grouping (stable across Plaid
      // description jitter); name/merchant_name remain as the display
      // string and as the fallback grouping key for pre-Enrich rows.
      `SELECT date, name, merchant_name, merchant_name_normalized,
              merchant_entity_id, merchant_logo_url, amount_cents, category_id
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
      merchant_logo_url: string | null;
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
  interface Agg { display: string; normalizedKey: string; nameCounts: Record<string, number>; months: Set<string>; totalCents: number; count: number; icon: string; color: string; amounts: number[]; logoUrl: string | null }
  const merchantAgg: Record<string, Agg> = {};
  for (const t of txns ?? []) {
    const key = groupKey(t);
    if (!key) continue;
    const raw = t.merchant_name_normalized || t.merchant_name || t.name;
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const monthKey = t.date.slice(0, 7);
    if (!merchantAgg[key]) merchantAgg[key] = { display: raw, normalizedKey: "", nameCounts: {}, months: new Set(), totalCents: 0, count: 0, icon: "", color: "", amounts: [], logoUrl: null };
    const a = merchantAgg[key]!;
    // Most recent non-null logo wins (scan is date-DESC), mirroring the
    // analytics top-merchants aggregation.
    if (!a.logoUrl && t.merchant_logo_url) a.logoUrl = t.merchant_logo_url;
    a.nameCounts[raw] = (a.nameCounts[raw] ?? 0) + 1;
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

  // Finalize each group's display as the most frequent raw name (see
  // pickDisplayName — a single Enrich mislabel must not rename the group).
  // normalizedKey follows display: overrides key off the SAME string the UI
  // exposes as `merchant` and sends back when writing an override
  // (exclude/frequency/expected/snooze). Deriving the key from the raw
  // `merchant_name` instead diverges whenever Enrich's brand name
  // (merchant_name_normalized, e.g. "Microsoft") differs from Plaid's raw
  // merchant_name (e.g. "MICROSOFT*XBOX") — the override is then stored under
  // one key and looked up under another, so it silently never applies
  // (cause of the "STILL ACTIVE does nothing" bug on enrich-branded subs).
  for (const a of Object.values(merchantAgg)) {
    a.display = pickDisplayName(a.nameCounts) || a.display;
    a.normalizedKey = normalizeMerchant(a.display) || a.display.toUpperCase();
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

  const heuristicUpcoming = [...auto, ...forceIncluded]
    .map(([key, data]) => ({
      merchant:     data.display,
      icon:         data.icon  || "🔄",
      color:        data.color || "#A8B5AF",
      typicalCents: Math.round(data.totalCents / data.count),
      groupNameKey: key.startsWith("ent:") ? null : key,
      logoUrl:      data.logoUrl,
    }))
    .sort((a, b) => b.typicalCents - a.typicalCents);

  // Fold Plaid MATURE outflow streams into the dashboard "upcoming" list.
  // Folded into computeRecurring so the result lands in the cached `recurring:`
  // payload — zero extra query on a cache hit. MATURE-only keeps the tight
  // 8-item dashboard list high-confidence; EARLY_DETECTION items surface on
  // the subscriptions page (with their badge) instead.
  const enriched = await enrichUpcomingWithMatureStreams(
    heuristicUpcoming, userId, env, monthStart, monthEnd, overrides.excludeSet,
  );
  return enriched.sort((a, b) => b.typicalCents - a.typicalCents).slice(0, 8);
}

/**
 * Dashboard-only enrichment: overlay Plaid's last_amount on matched upcoming
 * merchants and append MATURE outflow streams the 3-month heuristic missed
 * (new subscriptions, cross-bank patterns) — provided they haven't been
 * charged this month (so they're genuinely "upcoming") and the user hasn't
 * excluded them. Matched by normalized merchant name; MATURE-only for a
 * clean, high-confidence dashboard list.
 */
async function enrichUpcomingWithMatureStreams(
  upcoming:   RecurringMerchant[],
  userId:     string,
  env:        CompoundEnv,
  monthStart: string,
  monthEnd:   string,
  excludeSet: Set<string>,
): Promise<RecurringMerchant[]> {
  const streams = await loadPlaidStreams(userId, env);
  if (streams.length === 0) return upcoming;

  const mature = streams.filter((s) => s.stream_type === "outflow" && s.status === "MATURE");
  if (mature.length === 0) return upcoming;

  const now = new Date();
  const streamByName = new Map<string, PlaidRecurringStream>();
  for (const s of mature) indexStreamPreferFresher(streamByName, normalizeMerchant(streamDisplayName(s)), s);

  // Both the display name AND the raw-name grouping key count as "present" —
  // stream merchant_name is the raw-side string, so when Enrich's brand
  // display diverges from it the display-only match fails and the same bill
  // appends twice (the 2026-07-13 "CPS Energy" duplicate).
  const present = new Set<string>();
  for (const u of upcoming) {
    present.add(normalizeMerchant(u.merchant));
    if (u.groupNameKey) present.add(u.groupNameKey);
  }

  // Overlay last_amount on heuristic entries that Plaid also tracks. A
  // gap-stale stream's last_amount is old news (the ledger heuristic says the
  // bill still recurs — e.g. the charge moved to another card) — keep the
  // heuristic average instead. Match by display name, falling back to the
  // raw-name grouping key (same divergence case as `present` above).
  const overlaid = upcoming.map((u) => {
    const s = streamByName.get(normalizeMerchant(u.merchant))
      ?? (u.groupNameKey ? streamByName.get(u.groupNameKey) : undefined);
    if (!s || s.last_amount_cents <= 0 || isStreamGapStale(s, now)) return u;
    return { ...u, typicalCents: s.last_amount_cents };
  });

  // Append MATURE streams the heuristic missed — only if not charged this
  // month (genuinely upcoming), not user-excluded, and not gap-stale. This
  // list feeds Safe-to-Spend as "upcoming bills," so a dead-but-unflagged
  // stream here directly corrupts the headline money figure ("not charged
  // this month" is NOT the same as "due later this month" — a stream last
  // seen 14 months ago satisfies the former).
  for (const s of mature) {
    if (isTransferStream(s)) continue; // transfers aren't bills
    if (isStreamGapStale(s, now)) continue; // dead/paused — not upcoming
    const key = normalizeMerchant(streamDisplayName(s));
    if (present.has(key) || excludeSet.has(key)) continue;
    const seenThisMonth = !!s.last_date && s.last_date >= monthStart && s.last_date <= monthEnd;
    if (seenThisMonth) continue;
    overlaid.push({
      merchant:     streamDisplayName(s),
      icon:         "🔄",
      color:        "#A8B5AF",
      typicalCents: s.last_amount_cents > 0 ? s.last_amount_cents : s.average_amount_cents,
      logoUrl:      null, // recurring_streams carries no logo
    });
  }

  return overlaid;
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

  const { cashflowExclusionClauseForUsers } = await import("@/lib/categories/system");
  const scope = await getHouseholdReadScope(userId, env);
  // Household transfer+reward exclusion (canonical helper) — matches the
  // household-scoped scan + the household-keyed cache the result is stored under.
  const ex2 = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await ledgerForUser(userId, env)
    .prepare(
      // merchant_entity_id is the canonical grouping key when Enrich has
      // classified the row; legacy rows fall back to normalized name.
      `SELECT date, name, merchant_name, merchant_name_normalized,
              merchant_entity_id, merchant_logo_url, amount_cents, category_id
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
      merchant_logo_url: string | null;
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
    nameCounts:    Record<string, number>;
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
    logoUrl:       string | null;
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
    const inPrior = priorMonths.some((m) => t.date >= m.start && t.date <= m.end);
    if (!inPrior) continue;
    const mk = t.date.slice(0, 7);
    const day = parseInt(t.date.slice(8, 10), 10);

    if (!agg[key]) agg[key] = { display: raw, normalizedKey: "", nameCounts: {}, months: new Set(), days: [], amounts: [], monthAmounts: {}, lastDate: t.date, totalCents: 0, count: 0, icon: "", color: "", category: "Other", logoUrl: null };
    const a = agg[key]!;
    // Most recent non-null logo wins (scan is date-DESC), mirroring the
    // analytics top-merchants aggregation.
    if (!a.logoUrl && t.merchant_logo_url) a.logoUrl = t.merchant_logo_url;
    a.nameCounts[raw] = (a.nameCounts[raw] ?? 0) + 1;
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

  // Finalize each group's display as the most frequent raw name (see
  // pickDisplayName — a single Enrich mislabel must not rename the group).
  // Key overrides off the SAME string we expose as `display` (bill.merchant),
  // because that's what the subscriptions UI sends back when writing an
  // override (exclude/frequency/expected/snooze). Deriving the key from the
  // raw `merchant_name` instead diverges whenever Enrich's brand name
  // (merchant_name_normalized, e.g. "Microsoft") differs from Plaid's raw
  // merchant_name (e.g. "MICROSOFT*XBOX") — the override is then stored under
  // one key and looked up under another, so it silently never applies
  // (cause of the "STILL ACTIVE does nothing" bug on enrich-branded subs).
  for (const a of Object.values(agg)) {
    a.display = pickDisplayName(a.nameCounts) || a.display;
    a.normalizedKey = normalizeMerchant(a.display) || a.display.toUpperCase();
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
  const heuristicBills = [...passedHeuristic, ...forced]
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
      const stale = daysSinceLast >= expectedGapDays * 1.5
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
        color:            data.color    || "#A8B5AF",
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
        // Group key is `ent:<entityId>` when entity-grouped, else a normalized
        // merchant string. Surface both forms for stream matching.
        merchantEntityId: key.startsWith("ent:") ? key.slice(4) : null,
        groupNameKey:     key.startsWith("ent:") ? null : key,
        plaidStatus:      null, // set by enrichBillsWithPlaidStreams when a stream matches
        logoUrl:          data.logoUrl,
      } satisfies RecurringBill;
    })
    .sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);

  return enrichBillsWithPlaidStreams(heuristicBills, userId, env, overrides.staleSnoozedUntilByMerchant, overrides.excludeSet);
}

/**
 * Merge Plaid recurring stream data into the heuristic bill list.
 *
 * Three things happen here:
 *   1. For bills the heuristic already detected, overlay Plaid's frequency
 *      and last_amount_cents (more accurate than the rolling average).
 *   2. Add MATURE/EARLY_DETECTION streams the heuristic missed entirely
 *      (e.g. a brand-new subscription on its first month, or a stream
 *      Plaid detected cross-bank that our transaction history doesn't show).
 *   3. Mark heuristic bills as stale when Plaid says TOMBSTONED (they
 *      cancelled the sub and Plaid saw it; our window may not yet reflect it).
 *
 * Matching prefers Plaid Enrich entity_id (jitter-immune) — both the bill
 * (when entity-grouped) and the synced stream carry merchant_entity_id —
 * and falls back to normalized merchant name when either side lacks one.
 */
async function enrichBillsWithPlaidStreams(
  bills:  RecurringBill[],
  userId: string,
  env:    CompoundEnv,
  // User stale-snooze overrides (merchant key → YYYY-MM-DD). The user's
  // explicit "STILL ACTIVE" assertion must beat Plaid's TOMBSTONED inference,
  // which otherwise re-flags a snoozed bill as stale here — acute for annual
  // subs Plaid wrongly considers ended between yearly charges.
  staleSnoozedUntilByMerchant: Map<string, string> = new Map(),
  // User "not a subscription" exclusions (normalized merchant keys). An
  // excluded merchant never makes it into `bills`, so its stream arrives
  // here unmatched — without this guard the append loop re-adds it every
  // time and "Not a Sub" appears to do nothing. Acute for streams whose
  // PFC isn't TRANSFER_* (e.g. a credit-card payment classified as
  // LOAN_PAYMENTS), which slip past the transfer guard below.
  excludeSet: Set<string> = new Set(),
): Promise<RecurringBill[]> {
  const streams = await loadPlaidStreams(userId, env);
  if (streams.length === 0) return bills;

  const todayIso = new Date().toISOString().slice(0, 10);
  const isStaleSnoozed = (merchant: string): boolean => {
    const until = staleSnoozedUntilByMerchant.get(normalizeMerchant(merchant));
    return !!until && until > todayIso;
  };

  const outflowStreams = streams.filter((s) => s.stream_type === "outflow");

  // Index streams by entity id (primary) and normalized name (fallback).
  const streamByEntity = new Map<string, PlaidRecurringStream>();
  const streamByName   = new Map<string, PlaidRecurringStream>();
  for (const s of outflowStreams) {
    if (s.merchant_entity_id) indexStreamPreferFresher(streamByEntity, s.merchant_entity_id, s);
    indexStreamPreferFresher(streamByName, normalizeMerchant(streamDisplayName(s)), s);
  }

  // Track which streams we matched so we know what to add
  const matchedStreamIds = new Set<string>();

  function findStream(bill: RecurringBill): PlaidRecurringStream | undefined {
    if (bill.merchantEntityId) {
      const byEnt = streamByEntity.get(bill.merchantEntityId);
      if (byEnt) return byEnt;
    }
    // Display name first, then the raw-name grouping key — stream
    // merchant_name is the raw-side string, so when Enrich's brand display
    // diverges from it (or one mislabeled row skews the display) the
    // display-only lookup misses and the stream would append a duplicate
    // row instead of overlaying (the 2026-07-13 "CPS Energy" bug).
    return streamByName.get(normalizeMerchant(bill.merchant))
      ?? (bill.groupNameKey ? streamByName.get(bill.groupNameKey) : undefined);
  }

  const enriched: RecurringBill[] = bills.map((bill) => {
    const stream = findStream(bill);
    if (!stream) return bill;

    matchedStreamIds.add(stream.plaid_stream_id);

    // TOMBSTONED = Plaid says this subscription ended — force stale, UNLESS
    // the user explicitly marked it still active (STILL ACTIVE → snooze). The
    // user's assertion wins; the badge re-checks when the snooze expires.
    if (stream.status === "TOMBSTONED") {
      return { ...bill, stale: isStaleSnoozed(bill.merchant) ? false : true, plaidStatus: "UNKNOWN" as const };
    }

    const { frequencyMonths, frequencyDays } = plaidFrequencyToFields(stream.frequency);
    const plaidStatus = (stream.status === "MATURE" || stream.status === "EARLY_DETECTION")
      ? stream.status
      : ("UNKNOWN" as const);
    return {
      ...bill,
      // Plaid's last_amount is the most recent actual charge — prefer it
      // over the heuristic's rolling average for the display amount.
      typicalCents:     stream.last_amount_cents > 0 ? stream.last_amount_cents : bill.typicalCents,
      frequencyMonths:  frequencyDays ? 0 : frequencyMonths,
      frequencyDays:    frequencyDays,
      // MATURE = high Plaid confidence; treat as subscription-likely regardless of category
      categorySuggestsRecurring: stream.status === "MATURE" || bill.categorySuggestsRecurring,
      plaidStatus,
    };
  });

  // Add streams the heuristic missed (new subs, cross-bank patterns, etc.)
  const now = new Date();
  const { monthStart, monthEnd } = getMonthBoundaries();
  // Dedupe appended streams against rows already on the list (and against
  // each other). A dead twin from a re-linked Item shares the entity id
  // and/or display name with the live stream — the fresher-index above makes
  // the live one win the bill match, and this guard stops the dead twin from
  // appending the same subscription a second time at a stale amount.
  const presentEntities = new Set(enriched.map((b) => b.merchantEntityId).filter(Boolean));
  // Display name AND raw-name grouping key both count as "present" — same
  // divergence guard as findStream above.
  const presentNames = new Set<string>();
  for (const b of enriched) {
    presentNames.add(normalizeMerchant(b.merchant));
    if (b.groupNameKey) presentNames.add(b.groupNameKey);
  }
  // Fresher-first so when twins are BOTH unmatched, the live one appends and
  // the dead one is the duplicate that gets skipped — not the other way round.
  const appendCandidates = [...outflowStreams]
    .sort((a, b) => (b.last_date ?? "").localeCompare(a.last_date ?? ""));
  for (const stream of appendCandidates) {
    if (matchedStreamIds.has(stream.plaid_stream_id)) continue;
    if (stream.status !== "MATURE" && stream.status !== "EARLY_DETECTION") continue;
    // Transfers (brokerage MoneyLink, Venmo, bank-to-bank) aren't bills.
    if (isTransferStream(stream)) continue;
    const displayKey = normalizeMerchant(streamDisplayName(stream));
    // The user said "not a subscription" — the exclusion must beat the
    // stream merge, same as it beats the heuristic.
    if (excludeSet.has(displayKey)) continue;
    // Already represented on the list — by entity id or by display name.
    if (stream.merchant_entity_id && presentEntities.has(stream.merchant_entity_id)) continue;
    if (presentNames.has(displayKey)) continue;

    const { frequencyMonths, frequencyDays } = plaidFrequencyToFields(stream.frequency);
    const category = pfcToCategory(stream.pfc_primary);

    // "seen this month" = last_date is within the current calendar month
    const seenThisMonth = !!stream.last_date
      && stream.last_date >= monthStart
      && stream.last_date <= monthEnd;

    const stale = isStreamGapStale(stream, now)
      && !isStaleSnoozed(streamDisplayName(stream));

    enriched.push({
      merchant:         streamDisplayName(stream),
      icon:             "🔄",
      color:            "#A8B5AF",
      category,
      typicalCents:     stream.last_amount_cents > 0 ? stream.last_amount_cents : stream.average_amount_cents,
      typicalDay:       stream.last_date ? parseInt(stream.last_date.slice(8, 10), 10) : 1,
      seenThisMonth,
      monthlyFrequency: 1,
      frequencyMonths:  frequencyDays ? 0 : frequencyMonths,
      frequencyDays,
      anchorMonth:      stream.last_date?.slice(0, 7) ?? "",
      lastDate:         stream.last_date ?? "",
      stale,
      priceChange:      null,
      categorySuggestsRecurring: stream.status === "MATURE",
      expectedCents:    null,
      tolerancePct:     null,
      amountOutOfBand:  false,
      merchantEntityId: stream.merchant_entity_id,
      plaidStatus:      stream.status,
      logoUrl:          null, // recurring_streams carries no logo
    } satisfies RecurringBill);
    if (stream.merchant_entity_id) presentEntities.add(stream.merchant_entity_id);
    presentNames.add(displayKey);
  }

  return enriched.sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);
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
  /** Dominant Plaid Enrich entity id across this income source's deposits,
   *  used to match Plaid inflow streams by the jitter-immune key. Null when
   *  none of the deposits carried an entity id. */
  merchantEntityId: string | null;
  /** Plaid recurring-stream confidence when an inflow stream matched:
   *  'MATURE' | 'EARLY_DETECTION' | 'UNKNOWN'. Null when heuristic-only. */
  plaidStatus: "MATURE" | "EARLY_DETECTION" | "UNKNOWN" | null;
  /** Plaid Enrich merchant logo (transactions.merchant_logo_url) — most
   *  recent non-null across the source's deposits. Optional: absent on KV
   *  payloads written before this field existed; null on stream-appended
   *  rows (recurring_streams carries no logo). */
  logoUrl?: string | null;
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

  const { cashflowExclusionClauseForUsers } = await import("@/lib/categories/system");
  const scope = await getHouseholdReadScope(userId, env);
  // Household transfer+reward exclusion (canonical helper) — matches the
  // household-scoped scan + cache key; keeps both members' cashback out of
  // recurring-income detection.
  const excl = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results: txns } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT date, name, merchant_name, merchant_entity_id, merchant_logo_url, amount_cents, category_id
       FROM transactions
       WHERE ${sc.whereClause} AND date >= ? AND amount_cents < 0${excl.sql}
       ORDER BY date DESC LIMIT 2000`,
    )
    .bind(...sc.binds, earliestStart, ...excl.binds)
    .all<{
      date: string;
      name: string;
      merchant_name: string | null;
      merchant_entity_id: string | null;
      merchant_logo_url: string | null;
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

  interface Agg { display: string; months: Set<string>; days: number[]; dates: string[]; totalAbs: number; count: number; icon: string; color: string; entityCounts: Map<string, number>; logoUrl: string | null }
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
    if (!agg[key]) agg[key] = { display: raw, months: new Set(), days: [], dates: [], totalAbs: 0, count: 0, icon: "", color: "", entityCounts: new Map(), logoUrl: null };
    const a = agg[key]!;
    // Most recent non-null logo wins (scan is date-DESC).
    if (!a.logoUrl && t.merchant_logo_url) a.logoUrl = t.merchant_logo_url;
    a.months.add(mk);
    a.days.push(day);
    a.dates.push(t.date);
    a.totalAbs += Math.abs(t.amount_cents);
    a.count++;
    if (t.merchant_entity_id) a.entityCounts.set(t.merchant_entity_id, (a.entityCounts.get(t.merchant_entity_id) ?? 0) + 1);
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

  const heuristicIncome = Object.entries(agg)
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
      // Dominant entity id across this source's deposits, for stream matching.
      let dominantEntity: string | null = null;
      let dominantN = 0;
      for (const [ent, n] of data.entityCounts) {
        if (n > dominantN) { dominantEntity = ent; dominantN = n; }
      }
      return {
        source:           data.display,
        icon:             data.icon  || "💰",
        color:            data.color || "#1C8A64",
        typicalCents:     Math.round(data.totalAbs / data.count),
        typicalDay,
        seenThisMonth:    seenThisMonthSet.has(key),
        monthlyFrequency: data.months.size / 6,
        frequencyMonths,
        frequencyDays,
        anchorMonth,
        lastDate,
        merchantEntityId: dominantEntity,
        plaidStatus:      null,
        logoUrl:          data.logoUrl,
      } satisfies RecurringIncome;
    })
    .sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);

  return enrichIncomeWithPlaidStreams(heuristicIncome, userId, env, monthStart, monthEnd, overrides.excludeSet);
}

/**
 * Merge Plaid inflow recurring streams into the heuristic income list.
 * Same strategy as enrichBillsWithPlaidStreams but for deposits/payroll:
 * overlay Plaid's frequency + last_amount on matched income sources, and
 * add MATURE/EARLY_DETECTION inflow streams the heuristic missed (e.g. a
 * new job's first paycheck, before 3 months of history exist).
 */
async function enrichIncomeWithPlaidStreams(
  income:     RecurringIncome[],
  userId:     string,
  env:        CompoundEnv,
  monthStart: string,
  monthEnd:   string,
  // Same "Not a Sub"-beats-the-stream-merge guard as the bills variant —
  // an excluded source never enters `income`, so its stream is unmatched
  // and the append loop below would re-add it every compute.
  excludeSet: Set<string> = new Set(),
): Promise<RecurringIncome[]> {
  const streams = await loadPlaidStreams(userId, env);
  if (streams.length === 0) return income;

  const inflowStreams = streams.filter((s) => s.stream_type === "inflow");
  if (inflowStreams.length === 0) return income;

  // Index streams by entity (primary) and normalized name (fallback).
  const streamByEntity = new Map<string, PlaidRecurringStream>();
  const streamByName   = new Map<string, PlaidRecurringStream>();
  for (const s of inflowStreams) {
    if (s.merchant_entity_id) indexStreamPreferFresher(streamByEntity, s.merchant_entity_id, s);
    indexStreamPreferFresher(streamByName, normalizeMerchant(streamDisplayName(s)), s);
  }

  const matchedStreamIds = new Set<string>();

  function findStream(src: RecurringIncome): PlaidRecurringStream | undefined {
    if (src.merchantEntityId) {
      const byEnt = streamByEntity.get(src.merchantEntityId);
      if (byEnt) return byEnt;
    }
    return streamByName.get(normalizeMerchant(src.source));
  }

  const now = new Date();
  const enriched: RecurringIncome[] = income.map((src) => {
    const stream = findStream(src);
    if (!stream || stream.status === "TOMBSTONED") return src;

    matchedStreamIds.add(stream.plaid_stream_id);
    const { frequencyMonths, frequencyDays } = plaidFrequencyToFields(stream.frequency);
    const plaidStatus = (stream.status === "MATURE" || stream.status === "EARLY_DETECTION")
      ? stream.status
      : ("UNKNOWN" as const);
    return {
      ...src,
      typicalCents:    stream.last_amount_cents > 0 && !isStreamGapStale(stream, now)
        ? stream.last_amount_cents
        : src.typicalCents,
      frequencyMonths: frequencyDays ? 0 : frequencyMonths,
      frequencyDays,
      plaidStatus,
    };
  });

  // Add Plaid-detected income the heuristic missed (new employer, etc.)
  // Same dedupe as the bills variant: a dead twin stream from a re-linked
  // Item must not append the same income source a second time.
  const presentEntities = new Set(enriched.map((i) => i.merchantEntityId).filter(Boolean));
  const presentNames    = new Set(enriched.map((i) => normalizeMerchant(i.source)));
  // Fresher-first — same twin-dedup ordering rule as the bills variant.
  const appendCandidates = [...inflowStreams]
    .sort((a, b) => (b.last_date ?? "").localeCompare(a.last_date ?? ""));
  for (const stream of appendCandidates) {
    if (matchedStreamIds.has(stream.plaid_stream_id)) continue;
    if (stream.status !== "MATURE" && stream.status !== "EARLY_DETECTION") continue;
    // Transfers in (e.g. moving money from savings) aren't income.
    if (isTransferStream(stream)) continue;
    // Gap-stale = the deposit stopped arriving (old employer, ended benefit).
    // Expected-income math must not keep counting it.
    if (isStreamGapStale(stream, now)) continue;
    const displayKey = normalizeMerchant(streamDisplayName(stream));
    // User exclusion wins over the stream merge.
    if (excludeSet.has(displayKey)) continue;
    // Already represented — by entity id or display name.
    if (stream.merchant_entity_id && presentEntities.has(stream.merchant_entity_id)) continue;
    if (presentNames.has(displayKey)) continue;

    const { frequencyMonths, frequencyDays } = plaidFrequencyToFields(stream.frequency);
    const seenThisMonth = !!stream.last_date
      && stream.last_date >= monthStart
      && stream.last_date <= monthEnd;

    enriched.push({
      source:           streamDisplayName(stream),
      icon:             "💰",
      color:            "#1C8A64",
      typicalCents:     stream.last_amount_cents > 0 ? stream.last_amount_cents : stream.average_amount_cents,
      typicalDay:       stream.last_date ? parseInt(stream.last_date.slice(8, 10), 10) : 1,
      seenThisMonth,
      monthlyFrequency: 1,
      frequencyMonths:  frequencyDays ? 0 : frequencyMonths,
      frequencyDays,
      anchorMonth:      stream.last_date?.slice(0, 7) ?? "",
      lastDate:         stream.last_date ?? "",
      merchantEntityId: stream.merchant_entity_id,
      plaidStatus:      stream.status,
      logoUrl:          null, // recurring_streams carries no logo
    } satisfies RecurringIncome);
    if (stream.merchant_entity_id) presentEntities.add(stream.merchant_entity_id);
    presentNames.add(displayKey);
  }

  return enriched.sort((a, b) => a.typicalDay - b.typicalDay || b.typicalCents - a.typicalCents);
}
