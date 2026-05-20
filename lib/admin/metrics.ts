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

// â”€â”€ Constants â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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
export const DEFAULT_PLAID_COST_PER_ACCOUNT_USD          = 0.30;
export const DEFAULT_PLAID_COST_RECURRING_PER_ACCOUNT_USD = 0.15;
export const DEFAULT_PLAID_COST_REFRESH_PER_CALL_USD      = 0.12;

/** @deprecated kept for downstream that still reads PLAID_COST_PER_ITEM env var. */
export const DEFAULT_PLAID_COST_PER_ITEM_USD = 0.50;

export const STRIPE_FEE_PCT = 0.029;
export const STRIPE_FEE_PER_CHARGE_USD = 0.30;

/** Resend free-tier monthly send limit. Update if you upgrade plans. */
export const RESEND_PLAN_LIMIT = 3000;
/** D1 hard limit per database, in bytes (10 GB). The daily cron alerts at 8 GB. */
export const D1_DB_SIZE_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
/** Legacy Supabase free-tier cap, kept for older audit comparisons. */
export const SUPABASE_DB_SIZE_FREE_LIMIT_BYTES = 500 * 1024 * 1024;

export const ITEMS_PER_USER_ALERT_THRESHOLD = 5;
export const PLAID_ITEM_ALERT_THRESHOLDS = [500, 1000, 2000] as const;

// â”€â”€ Helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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

/** @deprecated Use plaidCostPerAccount(). Kept for any external callers. */
export function plaidCostPerItem(): number {
  return plaidCostPerAccount();
}

export function currentPeriodMonth(d: Date = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// â”€â”€ Aggregated metrics â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface CostMetrics {
  activeItems: number;
  needsReauthItems: number;
  activePlaidAccounts: number;
  /** Per-account monthly rate from Plaid. Drives plaidMonthlyCost. */
  plaidCostPerAccount: number;
  /** @deprecated Same value as plaidCostPerAccount — kept so old UI still compiles. */
  plaidCostPerItem: number;
  plaidMonthlyCost: number;
  plaidPerPayingUser: number | null;
  plaidPctOfMrr: number | null;
  avgItemsPerUser: number;
  avgAccountsPerUser: number;
  activeSubsTotal: number;
  activeSubsMonthly: number;
  activeSubsAnnual: number;
  trialingSubs: number;
  mrrUsd: number;
  stripeFeesUsd: number;
  emailSendsThisMonth: number;
  emailPlanLimit: number;
  emailUsagePct: number;
  dbSizeBytes: number;
  dbSizeLimitBytes: number;
  dbUsagePct: number;
  usersOverItemThreshold: { userId: string; items: number }[];
  unresolvedOrphanedItems: number;
  coachesApproved: number;
  coachesAtClientLimit: number;
  pendingCoachApplications: number;
  coachMrrUsd: number;
  combinedMrrUsd: number;
}

export async function fetchCostMetrics(): Promise<CostMetrics> {
  const env = await getEnvAsync();
  const periodMonth = currentPeriodMonth();

  // All single-row aggregates fan out in parallel against compound-core +
  // compound-audit. D1 latency is low enough that this is sub-100ms total.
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
  ]);

  const activeSubs = activeSubsRows.results ?? [];
  const coachSubs = coachSubsRows.results ?? [];
  const outliers = outliersRows.results ?? [];

  // â”€â”€ Coach MRR + at-limit count â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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

  const activeMonthly = activeSubs.filter((s) => s.plan === "monthly").length;
  const activeAnnual = activeSubs.filter((s) => s.plan === "annual").length;
  const activeSubsTotal = activeMonthly + activeAnnual;

  const mrrUsd =
    activeMonthly * PRICE_MONTHLY_USD + activeAnnual * (PRICE_ANNUAL_USD / 12);

  // Plaid bills per CONNECTED ACCOUNT now (not per Item). A typical link
  // brings 3-5 accounts per Item, so the cost equation shifts meaningfully.
  const costPerAccount     = plaidCostPerAccount();
  const activeItems        = activeItemsRow?.n        ?? 0;
  const needsReauthItems   = needsReauthRow?.n        ?? 0;
  const activePlaidAccounts = activeAccountsRow?.n    ?? 0;
  const plaidMonthlyCost   = activePlaidAccounts * costPerAccount;
  const plaidPerPayingUser = activeSubsTotal > 0 ? plaidMonthlyCost / activeSubsTotal : null;
  const plaidPctOfMrr      = mrrUsd > 0 ? plaidMonthlyCost / mrrUsd : null;
  const avgItemsPerUser    = activeSubsTotal > 0 ? activeItems / activeSubsTotal : 0;
  const avgAccountsPerUser = activeSubsTotal > 0 ? activePlaidAccounts / activeSubsTotal : 0;
  const stripeFeesUsd = mrrUsd * STRIPE_FEE_PCT + activeMonthly * STRIPE_FEE_PER_CHARGE_USD;

  const emailSends = emailRow?.count ?? 0;
  const emailUsagePct = RESEND_PLAN_LIMIT > 0 ? emailSends / RESEND_PLAN_LIMIT : 0;

  // D1 size — populated by the daily cron writing to KV. If unset, 0.
  const dbSizeBytes = cachedSize?.bytes ?? 0;
  const dbUsagePct = dbSizeBytes / D1_DB_SIZE_LIMIT_BYTES;

  return {
    activeItems,
    needsReauthItems,
    activePlaidAccounts,
    plaidCostPerAccount: costPerAccount,
    plaidCostPerItem:    costPerAccount, // legacy field — same value now
    plaidMonthlyCost,
    plaidPerPayingUser,
    plaidPctOfMrr,
    avgItemsPerUser,
    avgAccountsPerUser,
    activeSubsTotal,
    activeSubsMonthly: activeMonthly,
    activeSubsAnnual: activeAnnual,
    trialingSubs: trialingRow?.n ?? 0,
    mrrUsd,
    stripeFeesUsd,
    emailSendsThisMonth: emailSends,
    emailPlanLimit: RESEND_PLAN_LIMIT,
    emailUsagePct,
    dbSizeBytes,
    dbSizeLimitBytes: D1_DB_SIZE_LIMIT_BYTES,
    dbUsagePct,
    usersOverItemThreshold: outliers.map((row) => ({
      userId: row.user_id,
      items: Number(row.items_count),
    })),
    unresolvedOrphanedItems: orphansRow?.n ?? 0,
    coachesApproved: coachesApprovedRow?.n ?? 0,
    coachesAtClientLimit: coachIdsAtLimit.length,
    pendingCoachApplications: coachesPendingRow?.n ?? 0,
    coachMrrUsd,
    combinedMrrUsd: mrrUsd + coachMrrUsd,
  };
}

// â”€â”€ Formatters (display only) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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
