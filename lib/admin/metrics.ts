/**
 * Centralised cost-and-usage metrics for /admin and the daily cost-monitor
 * edge function.
 *
 * All queries here use the service-role admin client. Never expose these
 * functions to the client or import this module from a client component —
 * the result objects are aggregates and safe to render, but the *path* to
 * computing them goes through credentials that must stay server-side.
 *
 * Pricing assumptions:
 *   PRICE_MONTHLY_USD / PRICE_ANNUAL_USD live in app/(main)/_home/pricing-constants.
 *   When pricing changes update those + verify the Stripe Dashboard products.
 *
 * Stripe fee estimate:
 *   Stripe's standard US rate is 2.9% + $0.30 per successful charge. We
 *   approximate monthly fees as `MRR × 0.029 + activeMonthly × 0.30`.
 *   Annual subs only renew once a year so we exclude their $0.30 per-charge
 *   from the monthly estimate.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { PRICE_MONTHLY_USD, PRICE_ANNUAL_USD } from "@/app/(main)/_home/pricing-constants";
import { COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import type { CoachSubscriptionPlan } from "@/supabase/types";

// ── Constants ───────────────────────────────────────────────────────────────

export const DEFAULT_PLAID_COST_PER_ITEM_USD = 0.50;
export const STRIPE_FEE_PCT = 0.029;
export const STRIPE_FEE_PER_CHARGE_USD = 0.30;

/** Resend free-tier monthly send limit. Update if you upgrade plans. */
export const RESEND_PLAN_LIMIT = 3000;
/** Supabase Pro plan included DB size cap, in bytes (8 GB). */
export const SUPABASE_DB_SIZE_LIMIT_BYTES = 8 * 1024 * 1024 * 1024;
/** Supabase free-tier DB size cap, in bytes (500 MB). */
export const SUPABASE_DB_SIZE_FREE_LIMIT_BYTES = 500 * 1024 * 1024;

/** Default per-user "too many items" outlier threshold. */
export const ITEMS_PER_USER_ALERT_THRESHOLD = 5;

/** Plaid Items thresholds at which the cost monitor pings admin. */
export const PLAID_ITEM_ALERT_THRESHOLDS = [500, 1000, 2000] as const;

// ── Helpers ─────────────────────────────────────────────────────────────────

export function plaidCostPerItem(): number {
  const raw = process.env.PLAID_COST_PER_ITEM;
  if (!raw) return DEFAULT_PLAID_COST_PER_ITEM_USD;
  const v = parseFloat(raw);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_PLAID_COST_PER_ITEM_USD;
}

export function currentPeriodMonth(d: Date = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// ── Aggregated metrics ──────────────────────────────────────────────────────

export interface CostMetrics {
  // Plaid
  activeItems:          number;
  needsReauthItems:     number;
  plaidCostPerItem:     number;
  plaidMonthlyCost:     number;
  plaidPerPayingUser:   number | null;
  plaidPctOfMrr:        number | null; // 0..1
  avgItemsPerUser:      number;        // active items / active subs
  // Revenue
  activeSubsTotal:      number;
  activeSubsMonthly:    number;
  activeSubsAnnual:     number;
  trialingSubs:         number;
  mrrUsd:               number;
  // Stripe fees (estimated, monthly)
  stripeFeesUsd:        number;
  // Email
  emailSendsThisMonth:  number;
  emailPlanLimit:       number;
  emailUsagePct:        number; // 0..1
  // Supabase
  dbSizeBytes:          number;
  dbSizeLimitBytes:     number;
  dbUsagePct:           number; // 0..1
  // Outliers
  usersOverItemThreshold: { userId: string; items: number }[];
  // Orphans
  unresolvedOrphanedItems: number;
  // Compound for Coaches
  coachesApproved:         number;
  coachesAtClientLimit:    number;
  pendingCoachApplications: number;
  coachMrrUsd:             number;
  combinedMrrUsd:          number;
}

/**
 * Pulls every metric in one shot. Each underlying query is fast and indexed;
 * we still parallelise so the admin overview renders quickly under load.
 */
export async function fetchCostMetrics(): Promise<CostMetrics> {
  const admin = createAdminClient();
  const periodMonth = currentPeriodMonth();

  const [
    { count: activeItems },
    { count: needsReauthItems },
    { data: activeSubs },
    { count: trialingSubs },
    { data: emailRow },
    { data: dbSizeRpc },
    { data: outliers },
    { count: orphans },
    { count: coachesApproved },
    { count: pendingCoachApplications },
    { data: coachSubs },
  ] = await Promise.all([
    admin.from("plaid_items").select("id", { count: "exact", head: true }).eq("status", "active"),
    admin.from("plaid_items").select("id", { count: "exact", head: true }).eq("status", "needs_reauth"),
    admin.from("subscriptions").select("plan").eq("status", "active"),
    admin.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "trialing"),
    admin.from("email_send_counters").select("count").eq("period_month", periodMonth).maybeSingle(),
    admin.rpc("db_size_bytes"),
    admin.rpc("users_over_item_threshold", { p_threshold: ITEMS_PER_USER_ALERT_THRESHOLD }),
    admin.from("plaid_orphaned_items").select("id", { count: "exact", head: true }).is("resolved_at", null),
    admin.from("coach_profiles").select("id", { count: "exact", head: true }).eq("application_status", "approved"),
    admin.from("coach_profiles").select("id", { count: "exact", head: true }).eq("application_status", "pending"),
    admin.from("coach_subscriptions").select("plan, status, client_limit, coach_id").in("status", ["active", "trialing"]),
  ]);

  // ── Coach MRR + at-limit count ───────────────────────────────────────────
  let coachMrrUsd = 0;
  const coachIdsAtLimit: string[] = [];
  for (const cs of coachSubs ?? []) {
    coachMrrUsd += COACH_PLAN_DISPLAY[cs.plan as CoachSubscriptionPlan].priceUsd;
  }
  // Resolve at-limit coaches with a single roll-up query — cheaper than N+1.
  if (coachSubs && coachSubs.length > 0) {
    const coachIds = coachSubs.map((c) => c.coach_id);
    const { data: counts } = await admin
      .from("coach_connections")
      .select("coach_id")
      .in("coach_id", coachIds)
      .eq("status", "active");
    const byCoach = new Map<string, number>();
    for (const row of counts ?? []) byCoach.set(row.coach_id, (byCoach.get(row.coach_id) ?? 0) + 1);
    for (const cs of coachSubs) {
      const active = byCoach.get(cs.coach_id) ?? 0;
      if (active >= cs.client_limit) coachIdsAtLimit.push(cs.coach_id);
    }
  }

  const activeMonthly = (activeSubs ?? []).filter((s) => s.plan === "monthly").length;
  const activeAnnual  = (activeSubs ?? []).filter((s) => s.plan === "annual").length;
  const activeSubsTotal = activeMonthly + activeAnnual;

  const mrrUsd =
    activeMonthly * PRICE_MONTHLY_USD +
    activeAnnual  * (PRICE_ANNUAL_USD / 12);

  const costPerItem = plaidCostPerItem();
  const plaidMonthlyCost = (activeItems ?? 0) * costPerItem;
  const plaidPerPayingUser = activeSubsTotal > 0 ? plaidMonthlyCost / activeSubsTotal : null;
  const plaidPctOfMrr      = mrrUsd > 0 ? plaidMonthlyCost / mrrUsd : null;
  const avgItemsPerUser    = activeSubsTotal > 0 ? (activeItems ?? 0) / activeSubsTotal : 0;

  const stripeFeesUsd = mrrUsd * STRIPE_FEE_PCT + activeMonthly * STRIPE_FEE_PER_CHARGE_USD;

  const emailSends   = emailRow?.count ?? 0;
  const emailUsagePct = RESEND_PLAN_LIMIT > 0 ? emailSends / RESEND_PLAN_LIMIT : 0;

  const dbSizeBytes = typeof dbSizeRpc === "number" ? dbSizeRpc : 0;
  const dbUsagePct  = SUPABASE_DB_SIZE_LIMIT_BYTES > 0 ? dbSizeBytes / SUPABASE_DB_SIZE_LIMIT_BYTES : 0;

  return {
    activeItems:        activeItems ?? 0,
    needsReauthItems:   needsReauthItems ?? 0,
    plaidCostPerItem:   costPerItem,
    plaidMonthlyCost,
    plaidPerPayingUser,
    plaidPctOfMrr,
    avgItemsPerUser,
    activeSubsTotal,
    activeSubsMonthly:  activeMonthly,
    activeSubsAnnual:   activeAnnual,
    trialingSubs:       trialingSubs ?? 0,
    mrrUsd,
    stripeFeesUsd,
    emailSendsThisMonth: emailSends,
    emailPlanLimit:      RESEND_PLAN_LIMIT,
    emailUsagePct,
    dbSizeBytes,
    dbSizeLimitBytes:   SUPABASE_DB_SIZE_LIMIT_BYTES,
    dbUsagePct,
    usersOverItemThreshold: (outliers ?? []).map((row) => ({
      userId: row.user_id,
      items:  Number(row.items_count),
    })),
    unresolvedOrphanedItems: orphans ?? 0,
    coachesApproved:          coachesApproved ?? 0,
    coachesAtClientLimit:     coachIdsAtLimit.length,
    pendingCoachApplications: pendingCoachApplications ?? 0,
    coachMrrUsd,
    combinedMrrUsd:           mrrUsd + coachMrrUsd,
  };
}

// ── Formatters (display only) ───────────────────────────────────────────────

export function formatUsd(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export function formatBytes(n: number): string {
  if (n < 1024)              return `${n} B`;
  if (n < 1024 ** 2)         return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3)         return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return                            `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatPct(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return "—";
  return `${(p * 100).toFixed(1)}%`;
}
