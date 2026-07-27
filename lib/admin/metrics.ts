/**
 * Centralised cost-and-usage metrics for /admin and the daily cost-monitor
 * worker.
 *
 * Reads run against D1. The Worker-level cost-monitor cron writes its size
 * results to the KV key `metrics:dbSizeBytes` (Phase 6); we read that
 * cached value here so the admin page never has to call the CF management
 * API itself.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { PRICE_MONTHLY_USD, PRICE_ANNUAL_USD } from "@/app/(main)/_home/pricing-constants";
import { COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import type { CoachSubscriptionPlan } from "@/lib/types/db";
import {
  PADDLE_FEE_PCT,
  PADDLE_FEE_PER_CHARGE_USD,
  PLAID_BASE_COST_DEFAULT_USD,
  PLAID_REFRESH_COST_PER_CALL_DEFAULT_USD,
  resolvePlaidCostRates,
  resolvePlaidBaseCostPerAccount,
  resolvePlaidRefreshCostPerCall,
  blendPlaidMonthlyCost,
  costEnvFromProcessEnv,
} from "@/lib/plaid/cost-model";

// Re-exported for backward compatibility — Paddle fee constants used to be
// defined locally in this file; lib/plaid/cost-model.ts is now the single
// definition (shared with the cost-alerts cron).
export { PADDLE_FEE_PCT, PADDLE_FEE_PER_CHARGE_USD };

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Plaid 2026 pricing (per Plaid dashboard):
 *   • Transactions:           $0.30 per connected ACCOUNT / month
 *   • Recurring Transactions: $0.15 per connected ACCOUNT / month — ENABLED in
 *     prod, but PLUS-TIER ONLY (both lib/plaid/recurring.ts and
 *     lib/plaid/investments.ts gate their sync calls on isPlusTier) — a
 *     Base-tier account never triggers this product at Plaid regardless of
 *     the feature flag.
 *   • Investments Holdings:   $0.18 per connected INVESTMENT account / month —
 *     also Plus-tier only.
 *   • Transactions Refresh:   $0.12 per successful call             (`/api/plaid/refresh-balance`)
 *
 * The unit changed from per-Item to per-Account compared to legacy pricing
 * (a single Plaid Item can hold many accounts — checking + savings + CC +
 * loans), so the admin cost dashboard now counts connected accounts.
 *
 * Single source of truth for these rates: lib/plaid/cost-model.ts (shared
 * with the cost-alerts cron, which reads the same env flags from a Worker
 * `env` object instead of `process.env`).
 */
export const DEFAULT_PLAID_COST_PER_ACCOUNT_USD      = PLAID_BASE_COST_DEFAULT_USD;
export const DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD = PLAID_REFRESH_COST_PER_CALL_DEFAULT_USD;

/** Resend free-tier monthly send limit used for the admin dashboard's usage
 *  display. This is a STATIC constant, not read from the `RESEND_PLAN_LIMIT`
 *  env var the way lib/email/plan-limit.ts's resendPlanLimit() is (that's
 *  the value actually enforced at send time). If you set that env var to
 *  move off the free tier, update this constant too, or the dashboard's
 *  displayed plan limit / usage % will read stale against the real plan. */
export const RESEND_PLAN_LIMIT = 3000;
/** D1 hard limit per database, in bytes (10 GB). The daily cron alerts at 8 GB. */
export const D1_DB_SIZE_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;

export const ITEMS_PER_USER_ALERT_THRESHOLD = 5;
export const PLAID_ITEM_ALERT_THRESHOLDS = [500, 1000, 2000] as const;

/** Snapshot stored in KV for 30-day growth deltas. 32-day TTL so lookback always has data. */
const SNAPSHOT_TTL_SECS = 32 * 86_400;

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Override via env: PLAID_COST_PER_ACCOUNT (preferred) — falls back to the
 * legacy PLAID_COST_PER_ITEM if set (for backwards compat with existing
 * worker secrets), then to the default ($0.30). Delegates to the shared
 * lib/plaid/cost-model.ts resolver — `process.env` structurally satisfies
 * its `PlaidCostEnvVars` param shape.
 */
export function plaidCostPerAccount(): number {
  return resolvePlaidBaseCostPerAccount(costEnvFromProcessEnv());
}

/** Same env override pattern for the refresh-balance per-call rate. */
export function plaidCostRefreshPerCall(): number {
  return resolvePlaidRefreshCostPerCall(costEnvFromProcessEnv());
}

export function currentPeriodMonth(d: Date = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// ── Snapshot (for 30-day growth deltas) ──────────────────────────────────────

interface MetricsSnapshot {
  combinedMrrUsd: number;
  activeSubsTotal: number;
  totalUsers: number;
  at: string;
}

// ── Aggregated metrics ────────────────────────────────────────────────────────

/** Distribution of coaches by active client count. Buckets are ordered. */
export const COACH_DISTRIBUTION_BUCKETS = ["0", "1–5", "6–15", "16–30", "31+"] as const;
export type CoachBucket = typeof COACH_DISTRIBUTION_BUCKETS[number];

export interface CostMetrics {
  // Users
  totalUsers: number;

  // Plaid
  activeItems: number;
  needsReauthItems: number;
  activePlaidAccounts: number;
  /** Per-account monthly rate from Plaid. Drives plaidMonthlyCost. */
  plaidCostPerAccount: number;
  /** Base rate × all active accounts, PLUS the Recurring adder for accounts
   *  owned by a Plus-tier user/household and the Investments adder for
   *  Plus-tier investment-type accounts (both products are Plus-gated — see
   *  lib/plaid/cost-model.ts). Plus-tier attribution (own sub OR household-
   *  owner's sub) is a conservative estimate, not a full per-account
   *  resolution. */
  plaidMonthlyCost: number;
  plaidPerPayingUser: number | null;
  plaidPctOfMrr: number | null;
  avgItemsPerUser: number;
  avgAccountsPerUser: number;
  /** User IDs (up to 20) with needs_reauth items, for inline drill-in. */
  needsReauthUserIds: string[];

  // Subscriptions
  activeSubsTotal: number;
  activeSubsMonthly: number;
  activeSubsAnnual: number;
  trialingSubs: number;
  /**
   * Comp (complimentary) grants — migration 0148, lib/billing/comp.ts.
   * Free accounts with full access + Plus and no Paddle subscription. They
   * carry status='active', so surfacing the count keeps them from reading as
   * silent customers. They do NOT touch MRR: `mrrUsd` only counts plan
   * 'monthly'/'annual' and a comp row is 'legacy_free'.
   */
  compAccounts: number;

  // Revenue
  mrrUsd: number;
  processorFeesUsd: number;
  coachMrrUsd: number;
  combinedMrrUsd: number;
  /** Estimated net margin after Plaid + payment-processor (Paddle) costs. */
  estimatedProfitMargin: number | null;
  /** Coach MRR ÷ approved coaches. */
  revenuePerCoach: number | null;

  // Email + infra
  emailSendsThisMonth: number;
  emailPlanLimit: number;
  emailUsagePct: number;
  dbSizeBytes: number;
  dbSizeLimitBytes: number;
  dbUsagePct: number;
  /** ISO timestamp from the daily cron that last wrote the DB size to KV. */
  metricsDbSizeAt: string | null;

  // Outliers
  usersOverItemThreshold: { userId: string; items: number }[];
  unresolvedOrphanedItems: number;

  // Activation funnel
  funnelSignups: number;        // = totalUsers
  funnelOnboarded: number;      // completed onboarding
  funnelBankConnected: number;  // has at least one active Plaid item
  funnelPaying: number;         // has active or trialing sub

  // Trial conversion (current month)
  trialsStartedThisMonth: number;
  trialsConvertedThisMonth: number;

  // Coaches
  coachesApproved: number;
  coachesAtClientLimit: number;
  /** Coaches approved 30+ days ago with zero active clients. */
  coachActivationGap: number;
  /** Count of coaches per client-count bucket, ordered. */
  coachDistribution: Record<CoachBucket, number>;

  // 30-day growth deltas (null when no prior snapshot exists)
  mrrGrowth: number | null;
  subGrowth: number | null;
  userGrowth: number | null;
}

export async function fetchCostMetrics(): Promise<CostMetrics> {
  const env = await getEnvAsync();
  const periodMonth  = currentPeriodMonth();
  const startOfMonth = `${periodMonth}-01T00:00:00.000Z`;

  const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const coachGapCutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const [
    activeItemsRow,
    needsReauthRow,
    activeAccountsRow,
    plusTierAccountsRow,
    activeSubsRows,
    trialingRow,
    emailRow,
    outliersRows,
    orphansRow,
    coachesApprovedRow,
    coachSubsRows,
    cachedSize,
    // New queries:
    profilesRow,
    onboardedRow,
    bankConnectedRow,
    trialsThisMonthRow,
    trialsConvertedRow,
    coachGapRow,
    coachDistRows,
    needsReauthUserRows,
    lastMonthSnapshot,
    compRow,
  ] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM plaid_items WHERE status = 'active'")
      .first<{ n: number }>(),
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM plaid_items WHERE status = 'needs_reauth'")
      .first<{ n: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT COUNT(*) AS n FROM accounts
         WHERE plaid_item_id IS NOT NULL
           AND plaid_item_id IN (SELECT id FROM plaid_items WHERE status = 'active')`,
      )
      .first<{ n: number }>(),
    // Plus-tier attribution for the Recurring/Investments adders below —
    // conservative estimate: own subscription OR the household owner's
    // subscription grants Plus (mirrors lib/billing/tier.ts's cold path).
    // Comp grants (migration 0148) are deliberately NOT excluded here: a
    // comped account really does resolve to Plus, so its accounts really do
    // incur the Plus per-account Plaid cost. This is a COST query, not a
    // revenue one — excluding comp would understate what we actually pay.
    // No cross-DB JOIN needed since accounts/plaid_items/profiles/households/
    // subscriptions all live in DB_CORE.
    env.DB_CORE
      .prepare(
        `SELECT
           COUNT(*) AS plus_accounts,
           SUM(CASE WHEN a.type = 'investment' THEN 1 ELSE 0 END) AS plus_invest_accounts
         FROM accounts a
         JOIN plaid_items pi        ON pi.id = a.plaid_item_id
         JOIN profiles p            ON p.id = a.user_id
         LEFT JOIN subscriptions s  ON s.user_id = p.id
         LEFT JOIN households h     ON h.id = p.household_id
         LEFT JOIN subscriptions os ON os.user_id = h.owner_id
         WHERE pi.status = 'active'
           AND (
             (s.status IN ('active','trialing') AND s.plan_tier = 'plus')
             OR (os.status IN ('active','trialing') AND os.plan_tier = 'plus')
           )`,
      )
      .first<{ plus_accounts: number; plus_invest_accounts: number }>(),
    env.DB_CORE
      .prepare("SELECT plan FROM subscriptions WHERE status = 'active'")
      .all<{ plan: string }>(),
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'trialing'")
      .first<{ n: number }>(),
    env.DB_AUDIT
      .prepare("SELECT count FROM email_send_counters WHERE period_month = ? LIMIT 1")
      .bind(periodMonth)
      .first<{ count: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT user_id, COUNT(*) AS items_count
         FROM plaid_items
         WHERE status = 'active'
         GROUP BY user_id
         HAVING COUNT(*) > ?`,
      )
      .bind(ITEMS_PER_USER_ALERT_THRESHOLD)
      .all<{ user_id: string; items_count: number }>(),
    env.DB_CORE
      .prepare(
        "SELECT COUNT(*) AS n FROM plaid_orphaned_items WHERE resolved_at IS NULL",
      )
      .first<{ n: number }>(),
    env.DB_CORE
      .prepare(
        "SELECT COUNT(*) AS n FROM coach_profiles WHERE application_status = 'approved'",
      )
      .first<{ n: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT plan, status, client_limit, coach_id
         FROM coach_subscriptions
         WHERE status IN ('active','trialing')`,
      )
      .all<{ plan: string; status: string; client_limit: number; coach_id: string }>(),
    env.KV_CACHE.get<{ bytes: number; at: string }>("metrics:dbSizeBytes", "json"),

    // Total user count (moved from admin page)
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM profiles")
      .first<{ n: number }>(),

    // Funnel: completed onboarding
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM profiles WHERE onboarding_completed_at IS NOT NULL")
      .first<{ n: number }>(),

    // Funnel: has at least one active Plaid item
    env.DB_CORE
      .prepare("SELECT COUNT(DISTINCT user_id) AS n FROM plaid_items WHERE status = 'active'")
      .first<{ n: number }>(),

    // Trial conversion: subscriptions created this month (any status).
    // Comp grants are excluded from BOTH legs — a comped account never
    // started a trial and never converted one, so counting it would move the
    // conversion rate in whichever direction the comp happened to land.
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE created_at >= ? AND comp_reason IS NULL")
      .bind(startOfMonth)
      .first<{ n: number }>(),

    // Trial conversion: created this month AND now active
    env.DB_CORE
      .prepare(
        "SELECT COUNT(*) AS n FROM subscriptions WHERE created_at >= ? AND status = 'active' AND comp_reason IS NULL",
      )
      .bind(startOfMonth)
      .first<{ n: number }>(),

    // Coach activation gap: approved 30+ days, no active clients
    env.DB_CORE
      .prepare(
        `SELECT COUNT(*) AS n
         FROM coach_profiles cp
         WHERE cp.application_status = 'approved'
           AND cp.approved_at IS NOT NULL
           AND cp.approved_at <= ?
           AND NOT EXISTS (
             SELECT 1 FROM coach_connections cc
             WHERE cc.coach_id = cp.id AND cc.status = 'active'
           )`,
      )
      .bind(coachGapCutoff)
      .first<{ n: number }>(),

    // Coach client distribution (CTE — SQLite 3.x supported)
    env.DB_CORE
      .prepare(
        `WITH counts AS (
           SELECT cp.id AS coach_id, COUNT(cc.id) AS client_count
           FROM coach_profiles cp
           LEFT JOIN coach_connections cc ON cc.coach_id = cp.id AND cc.status = 'active'
           WHERE cp.application_status = 'approved'
           GROUP BY cp.id
         )
         SELECT
           CASE
             WHEN client_count = 0 THEN '0'
             WHEN client_count <= 5 THEN '1-5'
             WHEN client_count <= 15 THEN '6-15'
             WHEN client_count <= 30 THEN '16-30'
             ELSE '31+'
           END AS bucket,
           COUNT(*) AS cnt
         FROM counts
         GROUP BY bucket`,
      )
      .all<{ bucket: string; cnt: number }>(),

    // Needs-reauth users for drill-in (up to 20)
    env.DB_CORE
      .prepare(
        "SELECT DISTINCT user_id FROM plaid_items WHERE status = 'needs_reauth' LIMIT 20",
      )
      .all<{ user_id: string }>(),

    // Prior snapshot for growth deltas
    env.KV_CACHE.get<MetricsSnapshot>(`metrics:snapshot:${thirtyDaysAgo}`, "json"),

    // Comp grants (migration 0148) — free accounts, not customers.
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE comp_reason IS NOT NULL")
      .first<{ n: number }>(),
  ]);

  const activeSubs = activeSubsRows.results ?? [];
  const coachSubs  = coachSubsRows.results  ?? [];
  const outliers   = outliersRows.results   ?? [];
  const distRows   = coachDistRows.results  ?? [];
  const reauthUsers = needsReauthUserRows.results ?? [];

  // ── Coach MRR + at-limit count ─────────────────────────────────────────────
  let coachMrrUsd = 0;
  for (const cs of coachSubs) {
    coachMrrUsd += COACH_PLAN_DISPLAY[cs.plan as CoachSubscriptionPlan].priceUsd;
  }
  const coachIdsAtLimit: string[] = [];
  if (coachSubs.length > 0) {
    const coachIds = coachSubs.map((c) => c.coach_id);
    const placeholders = coachIds.map(() => "?").join(",");
    const { results: counts } = await env.DB_CORE
      .prepare(
        `SELECT coach_id, COUNT(*) AS n
         FROM coach_connections
         WHERE coach_id IN (${placeholders}) AND status = 'active'
         GROUP BY coach_id`,
      )
      .bind(...coachIds)
      .all<{ coach_id: string; n: number }>();
    const byCoach = new Map<string, number>();
    for (const row of counts ?? []) byCoach.set(row.coach_id, row.n);
    for (const cs of coachSubs) {
      const active = byCoach.get(cs.coach_id) ?? 0;
      if (active >= cs.client_limit) coachIdsAtLimit.push(cs.coach_id);
    }
  }

  const activeMonthly   = activeSubs.filter((s) => s.plan === "monthly").length;
  const activeAnnual    = activeSubs.filter((s) => s.plan === "annual").length;
  const activeSubsTotal = activeMonthly + activeAnnual;
  const trialingSubs    = trialingRow?.n ?? 0;
  // Comp rows are plan 'legacy_free', so the two filters above already keep
  // them out of activeSubsTotal / mrrUsd and every per-paying-user ratio
  // derived from it. Counted only for visibility.
  const compAccounts    = compRow?.n ?? 0;

  const mrrUsd =
    activeMonthly * PRICE_MONTHLY_USD + activeAnnual * (PRICE_ANNUAL_USD / 12);

  const costPerAccount      = plaidCostPerAccount();
  const activeItems         = activeItemsRow?.n         ?? 0;
  const needsReauthItems    = needsReauthRow?.n         ?? 0;
  const activePlaidAccounts = activeAccountsRow?.n      ?? 0;

  // Recurring/Investments are Plus-gated products — they only bill at Plaid
  // for accounts owned by a Plus-tier user or a Plus-tier household owner.
  // plusTierAccountsRow gives a conservative estimate of how many active
  // accounts fall into that bucket (own-sub OR household-owner-sub Plus),
  // not a full per-account resolution — see the CostMetrics doc comment.
  const rates               = resolvePlaidCostRates(costEnvFromProcessEnv());
  const plaidMonthlyCost = blendPlaidMonthlyCost(
    activePlaidAccounts,
    plusTierAccountsRow?.plus_accounts        ?? 0,
    plusTierAccountsRow?.plus_invest_accounts ?? 0,
    rates,
  );
  const plaidPerPayingUser  = activeSubsTotal > 0 ? plaidMonthlyCost / activeSubsTotal : null;
  const plaidPctOfMrr       = mrrUsd > 0 ? plaidMonthlyCost / mrrUsd : null;
  const avgItemsPerUser     = activeSubsTotal > 0 ? activeItems / activeSubsTotal : 0;
  const avgAccountsPerUser  = activeSubsTotal > 0 ? activePlaidAccounts / activeSubsTotal : 0;
  const processorFeesUsd = mrrUsd * PADDLE_FEE_PCT + activeMonthly * PADDLE_FEE_PER_CHARGE_USD;

  const emailSends    = emailRow?.count ?? 0;
  const emailUsagePct = RESEND_PLAN_LIMIT > 0 ? emailSends / RESEND_PLAN_LIMIT : 0;

  const dbSizeBytes = cachedSize?.bytes ?? 0;
  const dbUsagePct  = dbSizeBytes / D1_DB_SIZE_LIMIT_BYTES;

  const combinedMrrUsd       = mrrUsd + coachMrrUsd;
  const coachesApproved      = coachesApprovedRow?.n ?? 0;
  const totalUsers           = profilesRow?.n ?? 0;
  const funnelOnboarded      = onboardedRow?.n ?? 0;
  const funnelBankConnected  = bankConnectedRow?.n ?? 0;
  const funnelPaying         = activeSubsTotal + trialingSubs;

  const estimatedProfitMargin = combinedMrrUsd > 0
    ? (combinedMrrUsd - plaidMonthlyCost - processorFeesUsd) / combinedMrrUsd
    : null;
  const revenuePerCoach = coachesApproved > 0 ? coachMrrUsd / coachesApproved : null;

  // ── Coach distribution ─────────────────────────────────────────────────────
  // SQL returns bucket labels like '1-5'; we normalise to the display form '1–5'.
  const bucketNormalise: Record<string, CoachBucket> = {
    "0": "0", "1-5": "1–5", "6-15": "6–15", "16-30": "16–30", "31+": "31+",
  };
  const coachDistribution: Record<CoachBucket, number> = { "0": 0, "1–5": 0, "6–15": 0, "16–30": 0, "31+": 0 };
  for (const row of distRows) {
    const key = bucketNormalise[row.bucket];
    if (key) coachDistribution[key] = row.cnt;
  }

  // ── Growth deltas ──────────────────────────────────────────────────────────
  const mrrGrowth  = lastMonthSnapshot ? combinedMrrUsd  - lastMonthSnapshot.combinedMrrUsd  : null;
  const subGrowth  = lastMonthSnapshot ? activeSubsTotal - lastMonthSnapshot.activeSubsTotal  : null;
  const userGrowth = lastMonthSnapshot ? totalUsers      - lastMonthSnapshot.totalUsers       : null;

  // ── Write today's snapshot for future delta comparisons ───────────────────
  const todayKey = new Date().toISOString().slice(0, 10);
  const snapshot: MetricsSnapshot = { combinedMrrUsd, activeSubsTotal, totalUsers, at: new Date().toISOString() };
  await env.KV_CACHE.put(
    `metrics:snapshot:${todayKey}`,
    JSON.stringify(snapshot),
    { expirationTtl: SNAPSHOT_TTL_SECS },
  ).catch(() => undefined);

  return {
    totalUsers,
    activeItems,
    needsReauthItems,
    activePlaidAccounts,
    plaidCostPerAccount: costPerAccount,
    plaidMonthlyCost,
    plaidPerPayingUser,
    plaidPctOfMrr,
    avgItemsPerUser,
    avgAccountsPerUser,
    needsReauthUserIds: reauthUsers.map((r) => r.user_id),
    activeSubsTotal,
    activeSubsMonthly: activeMonthly,
    activeSubsAnnual:  activeAnnual,
    trialingSubs,
    compAccounts,
    mrrUsd,
    processorFeesUsd,
    coachMrrUsd,
    combinedMrrUsd,
    estimatedProfitMargin,
    revenuePerCoach,
    emailSendsThisMonth: emailSends,
    emailPlanLimit: RESEND_PLAN_LIMIT,
    emailUsagePct,
    dbSizeBytes,
    dbSizeLimitBytes: D1_DB_SIZE_LIMIT_BYTES,
    dbUsagePct,
    metricsDbSizeAt: cachedSize?.at ?? null,
    usersOverItemThreshold: outliers.map((row) => ({
      userId: row.user_id,
      items: Number(row.items_count),
    })),
    unresolvedOrphanedItems: orphansRow?.n ?? 0,
    funnelSignups:       totalUsers,
    funnelOnboarded,
    funnelBankConnected,
    funnelPaying,
    trialsStartedThisMonth:   trialsThisMonthRow?.n ?? 0,
    trialsConvertedThisMonth: trialsConvertedRow?.n  ?? 0,
    coachesApproved,
    coachesAtClientLimit: coachIdsAtLimit.length,
    coachActivationGap: coachGapRow?.n ?? 0,
    coachDistribution,
    mrrGrowth,
    subGrowth,
    userGrowth,
  };
}

// ── Merchant-enrichment cache metrics ─────────────────────────────────────────

/**
 * Plaid Enrich cache health, read from compound-cache (`DB_CACHE`).
 *
 * Surfaces the two things the scale roadmap cares about (docs/scale-roadmap.md,
 * docs/db-split-plan.md "Still TODO"): the merchant_intelligence backlog by
 * status, and the cache hit-rate — the lever that keeps per-transaction enrich
 * spend sublinear as users grow. A high hit-rate means most lookups are free
 * D1 reads instead of $0.002 Plaid calls.
 */
export interface EnrichMetrics {
  /** merchant_intelligence row counts by enrich_status. */
  statusCounts: { ok: number; pending: number; failed: number; disabled: number };
  /** Total cached merchant rows (= cumulative cache misses ever paid for). */
  totalMerchants: number;
  /** Sum of hit_count across all rows — cumulative free cache reads served. */
  totalCacheHits: number;
  /**
   * Fraction of merchant lookups served from cache vs. needing an enrich call:
   * hits / (hits + uniqueMerchants). null until the cache has any rows. Each
   * merchant costs exactly one enrich (the miss that created its row); every
   * later lookup is a hit, so this is the share of lookups that were free.
   */
  cacheHitRate: number | null;
  /** Enrich calls in the last 7 days, from the audit table. */
  enrich7dOk: number;
  enrich7dFailed: number;
  /** Estimated enrich spend over the last 7 days, in USD. */
  enrich7dCostUsd: number;
}

export async function fetchEnrichMetrics(): Promise<EnrichMetrics> {
  const env = await getEnvAsync();
  const empty: EnrichMetrics = {
    statusCounts: { ok: 0, pending: 0, failed: 0, disabled: 0 },
    totalMerchants: 0,
    totalCacheHits: 0,
    cacheHitRate: null,
    enrich7dOk: 0,
    enrich7dFailed: 0,
    enrich7dCostUsd: 0,
  };

  // DB_CACHE is wipeable and may be empty before enrich is enabled in an env;
  // never let a cache-read hiccup take down the admin overview.
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [statusRes, auditRes] = await Promise.all([
      env.DB_CACHE
        .prepare(
          `SELECT enrich_status, COUNT(*) AS n, COALESCE(SUM(hit_count), 0) AS hits
           FROM merchant_intelligence GROUP BY enrich_status`,
        )
        .all<{ enrich_status: string; n: number; hits: number }>(),
      env.DB_CACHE
        .prepare(
          `SELECT outcome, COUNT(*) AS n, COALESCE(SUM(cost_cents), 0) AS cost
           FROM merchant_intelligence_audit WHERE called_at >= ? GROUP BY outcome`,
        )
        .bind(sevenDaysAgo)
        .all<{ outcome: string; n: number; cost: number }>(),
    ]);

    const statusCounts = { ok: 0, pending: 0, failed: 0, disabled: 0 };
    let totalMerchants = 0;
    let totalCacheHits = 0;
    for (const r of statusRes.results ?? []) {
      if (r.enrich_status === "ok" || r.enrich_status === "pending" || r.enrich_status === "failed" || r.enrich_status === "disabled") {
        statusCounts[r.enrich_status] = r.n;
      }
      totalMerchants += r.n;
      totalCacheHits += Number(r.hits) || 0;
    }
    const denom = totalCacheHits + totalMerchants;
    const cacheHitRate = denom > 0 ? totalCacheHits / denom : null;

    let enrich7dOk = 0;
    let enrich7dFailed = 0;
    let enrich7dCostCents = 0;
    for (const r of auditRes.results ?? []) {
      if (r.outcome === "ok") enrich7dOk = r.n;
      else if (r.outcome === "failed") enrich7dFailed = r.n;
      enrich7dCostCents += Number(r.cost) || 0;
    }

    return {
      statusCounts,
      totalMerchants,
      totalCacheHits,
      cacheHitRate,
      enrich7dOk,
      enrich7dFailed,
      enrich7dCostUsd: enrich7dCostCents / 100,
    };
  } catch {
    return empty;
  }
}

// ── Formatters (display only) ─────────────────────────────────────────────────

export function formatUsd(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatPct(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return "—";
  return `${(p * 100).toFixed(1)}%`;
}
