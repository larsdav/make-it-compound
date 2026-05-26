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

// ── Constants ─────────────────────────────────────────────────────────────────

/**
 * Plaid 2026 pricing (per Plaid dashboard):
 *   • Transactions:           $0.30 per connected ACCOUNT / month
 *   • Recurring Transactions: $0.15 per connected ACCOUNT / month   (not currently enabled)
 *   • Transactions Refresh:   $0.12 per successful call             (`/api/plaid/refresh-balance`)
 *
 * The unit changed from per-Item to per-Account compared to legacy pricing
 * (a single Plaid Item can hold many accounts — checking + savings + CC +
 * loans), so the admin cost dashboard now counts connected accounts.
 */
export const DEFAULT_PLAID_COST_PER_ACCOUNT_USD      = 0.30;
export const DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD = 0.12;

export const STRIPE_FEE_PCT = 0.029;
export const STRIPE_FEE_PER_CHARGE_USD = 0.30;

/** Resend free-tier monthly send limit. Update if you upgrade plans. */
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
 * worker secrets), then to the default ($0.30).
 */
export function plaidCostPerAccount(): number {
  const raw = process.env.PLAID_COST_PER_ACCOUNT ?? process.env.PLAID_COST_PER_ITEM;
  if (!raw) return DEFAULT_PLAID_COST_PER_ACCOUNT_USD;
  const v = parseFloat(raw);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_PLAID_COST_PER_ACCOUNT_USD;
}

/** Same env override pattern for the refresh-balance per-call rate. */
export function plaidCostRefreshPerCall(): number {
  const raw = process.env.PLAID_COST_REFRESH_PER_CALL;
  if (!raw) return DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD;
  const v = parseFloat(raw);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD;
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

  // Revenue
  mrrUsd: number;
  stripeFeesUsd: number;
  coachMrrUsd: number;
  combinedMrrUsd: number;
  /** Estimated net margin after Plaid + Stripe costs. */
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
  pendingCoachApplications: number;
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
    activeSubsRows,
    trialingRow,
    emailRow,
    outliersRows,
    orphansRow,
    coachesApprovedRow,
    coachesPendingRow,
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
        "SELECT COUNT(*) AS n FROM coach_profiles WHERE application_status = 'pending'",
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

    // Trial conversion: subscriptions created this month (any status)
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE created_at >= ?")
      .bind(startOfMonth)
      .first<{ n: number }>(),

    // Trial conversion: created this month AND now active
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE created_at >= ? AND status = 'active'")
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

  const mrrUsd =
    activeMonthly * PRICE_MONTHLY_USD + activeAnnual * (PRICE_ANNUAL_USD / 12);

  const costPerAccount      = plaidCostPerAccount();
  const activeItems         = activeItemsRow?.n         ?? 0;
  const needsReauthItems    = needsReauthRow?.n         ?? 0;
  const activePlaidAccounts = activeAccountsRow?.n      ?? 0;
  const plaidMonthlyCost    = activePlaidAccounts * costPerAccount;
  const plaidPerPayingUser  = activeSubsTotal > 0 ? plaidMonthlyCost / activeSubsTotal : null;
  const plaidPctOfMrr       = mrrUsd > 0 ? plaidMonthlyCost / mrrUsd : null;
  const avgItemsPerUser     = activeSubsTotal > 0 ? activeItems / activeSubsTotal : 0;
  const avgAccountsPerUser  = activeSubsTotal > 0 ? activePlaidAccounts / activeSubsTotal : 0;
  const stripeFeesUsd = mrrUsd * STRIPE_FEE_PCT + activeMonthly * STRIPE_FEE_PER_CHARGE_USD;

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
    ? (combinedMrrUsd - plaidMonthlyCost - stripeFeesUsd) / combinedMrrUsd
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
    mrrUsd,
    stripeFeesUsd,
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
    pendingCoachApplications: coachesPendingRow?.n ?? 0,
    coachActivationGap: coachGapRow?.n ?? 0,
    coachDistribution,
    mrrGrowth,
    subGrowth,
    userGrowth,
  };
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
