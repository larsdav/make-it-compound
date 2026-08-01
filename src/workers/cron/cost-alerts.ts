/**
 * Cost-threshold monitor — runs inside the daily cron on the consumer worker.
 *
 * Why this exists:
 *   The admin dashboard at /admin computes cost metrics on-render, but if
 *   nobody loads the page, threshold breaches go unnoticed. This module
 *   proactively checks each threshold every 24 h and emails the admin when
 *   one trips. The cost_alert_history table dedups so a single threshold
 *   fires at most once per month.
 *
 * Surfaces alerts for:
 *   • Plaid Items count > 500 / 1000 / 2000
 *   • Resend monthly sends > 80% of plan limit
 *   • Users with > 5 active Plaid Items (outlier per user)
 *   • Households with > 20 connected accounts on one shared subscription
 *     (count-based early warning)
 *   • Households whose estimated Plaid $/mo (by product mix AND resolved plan
 *     tier — Recurring/Investments only bill on Plus households) reaches
 *     their tier's net subscription revenue — margin-NEGATIVE households
 *     (the actionable signal)
 *   • Non-Plus users/households still showing Plaid-sourced investment
 *     holdings or recurring-stream rows — Plaid bills these PRODUCTS at the
 *     Item level until explicitly detached, so a Plus→Base downgrade doesn't
 *     stop the charge just because our code stopped calling them (detect-only)
 *   • Workers AI daily-call budget (lib/ai/budget.ts) crossing 80% of its cap
 *     on today's or yesterday's count — catches a runaway loop/retry storm
 *     before every AI surface silently degrades to its deterministic fallback
 *   • Newly-detected orphaned Plaid Items (subscription cancelled but Item
 *     still active — we keep paying Plaid for nothing)
 *   • Zero-account "zombie" Plaid Items (active Item, no accounts — a re-link
 *     husk whose revoke failed; billed + dead-letters webhooks, even for
 *     active subscribers the orphan detector misses)
 *   • Items still sending webhooks with NO plaid_items row at all — stranded
 *     at Plaid with the access_token discarded, so only Plaid support can
 *     remove them (detect-only; not filed to the revoke UI, which needs a
 *     token)
 *   • Household duplicate connections (two members linked the same real-world
 *     account — double Plaid cost + double-counted transactions; detect-only)
 *   • D1 size > 8 GB (warn) or > 9.5 GB (shard needed)
 *   • Transaction archival stalled (2+ consecutive nights archiving nothing
 *     while a backlog exists, or the health record went stale) — a stalled
 *     archive looks identical to organic ledger growth at the size alarm
 *   • Entitlement reaper unhealthy — its daily run stopped (stale health
 *     record) or reported revoke failures, meaning dead accounts may be
 *     accruing Plaid cost again
 *
 * Adding a new alert: add a row to THRESHOLDS, write a check function that
 * pushes `Alert` objects into the array, and the deliver loop handles
 * dedup + email + history bookkeeping for you.
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { sendAdminAlert } from "./alert-email";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { resendPlanLimit } from "@/lib/email/plan-limit";
import { decryptAccountMask } from "@/lib/encryption";
import { isEntitledToApp, type OwnSubRow } from "@/lib/billing/entitlement";
import { allLedgerShards } from "@/lib/db/ledger";
import { readOpsCounter } from "@/lib/ops-counters";
import {
  type PlaidCostEnvVars,
  type PlaidCostRates,
  resolvePlaidCostRates,
  estimateHouseholdPlaidCost,
  isHouseholdMarginNegative,
  isGrantingPlusTier,
  HOUSEHOLD_MARGIN_ALERT_FRACTION,
} from "@/lib/plaid/cost-model";

// Re-exported for backward compatibility — these used to be defined locally
// in this file; lib/plaid/cost-model.ts is now the single source of truth
// (shared with lib/admin/metrics.ts, which reads the same env flags from
// process.env instead of a Worker env object).
export {
  resolvePlaidCostRates,
  estimateHouseholdPlaidCost,
  isHouseholdMarginNegative,
  type PlaidCostRates,
};

const log = logger.child({ module: "cron.cost-alerts" });

export interface CostAlertEnv extends PlaidCostEnvVars {
  DB_CORE:               D1Database;
  /** compound-ledger — used by detectPlaidProductRatchet (account_holdings,
   *  recurring_streams), via allLedgerShards(env) — never read directly. */
  DB_LEDGER:             D1Database;
  DB_AUDIT:              D1Database;
  /** compound-cache — used by checkEnrichFailures to surface Plaid Enrich
   *  health. */
  DB_CACHE:              D1Database;
  KV_CACHE:              KVNamespace;
  RESEND_API_KEY?:       string;
  ADMIN_ALERT_EMAIL?:    string;
  ANALYTICS?:            import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:          string;
  // Home-value (AVM) integration cost model — used by checkHomeValueCost.
  HOME_VALUE_ENABLED?:        string; // "true" → integration live
  HOME_VALUE_COST_PER_LOOKUP?: string; // USD per AVM call (default 0.20)
  /** Workers AI daily-call cap override — mirrors lib/ai/budget.ts's
   *  AI_DAILY_CALL_CAP (default 10,000; duplicated, not imported — see
   *  checkAiUsage). Used only by checkAiUsage. */
  AI_DAILY_CALL_CAP?: string;
}

interface Alert {
  metric:    string;
  threshold: number;
  observed:  number;
  subject:   string;
  body:      string; // HTML
}

// Plan limit single-sourced in lib/email/plan-limit.ts (shared with the
// email-queue kill switch). The plan-limit module is plain TS — no Next.js
// imports — so it's safe in the cron worker.
const RESEND_USAGE_THRESHOLD  = 0.80;      // 80% of plan
/** Cloudflare Email Sending included monthly quota on Workers Paid (then
 *  $0.35/1k — cheap, so the 80% warning is informational, not a kill
 *  switch). Update if the CF plan terms change. */
const CF_EMAIL_INCLUDED_QUOTA    = 3_000;
const CF_EMAIL_USAGE_THRESHOLD   = 0.80;
/** Cloudflare send failures (today + yesterday, KV counters bumped by
 *  sendQueuedEmail's fallback path) above this trip an alert. Every failure
 *  already fell back to Resend, so delivery is intact — the alert exists so
 *  a silently 100%-broken Cloudflare path (bad binding, quota, beta
 *  breakage) gets noticed instead of quietly billing Resend forever. */
const CF_EMAIL_FAILURES_THRESHOLD = 10;
const PLAID_ITEM_TRIPWIRES    = [500, 1_000, 2_000];
const PLAID_ITEMS_PER_USER    = 5;
/**
 * Connected-accounts ceiling for a single HOUSEHOLD scope. Every member rides
 * on the owner's one subscription but links their own Plaid accounts, so cost
 * scales per-member while revenue is flat — the per-user item check above
 * (keyed on user_id) misses this entirely. At $0.30/account, 20 accounts ≈
 * $6/mo of Plaid against a single $9.99 Base sub (~60-70% of net revenue).
 * The household cap is 2 members (a couple — MAX_HOUSEHOLD_MEMBERS in
 * lib/household.ts, lowered from 6 on 2026-06-24); a generous 2-person
 * household at ~10 accounts each still sits well under this threshold, so 20
 * is already a meaningful outlier regardless of household size.
 */
const HOUSEHOLD_ACCOUNTS_THRESHOLD = 20;
// Plaid per-account rates, the Paddle fee constants, and the household margin
// fraction now live in lib/plaid/cost-model.ts (imported above) — the single
// source of truth shared with lib/admin/metrics.ts.
const D1_WARN_BYTES           = 8 * 1024 ** 3;   // 8 GB
const D1_SHARD_BYTES          = 9.5 * 1024 ** 3; // 9.5 GB
/** Home-value AVM cost: per-lookup USD (RentCast-ish) + account-count tripwires.
 *  One auto refresh/account/month, so monthly spend ≈ accounts × per-lookup. */
const HOME_VALUE_COST_PER_LOOKUP_DEFAULT = 0.20;
const HOME_VALUE_ACCOUNT_TRIPWIRES       = [250, 1_000, 5_000];
/** Per-user auto-sync property outlier — more than this is worth a look (a
 *  normal user has 1, maybe a handful for a small landlord). */
const HOME_VALUE_PER_USER_THRESHOLD = 10;
/** Workers AI daily-call budget usage tripwire (checkAiUsage) — 80%, same
 *  threshold convention as the other usage checks in this file. */
const AI_USAGE_THRESHOLD = 0.80;
/**
 * Mirrors lib/ai/budget.ts's DEFAULT_DAILY_CALL_CAP. That constant isn't
 * exported (a deliberate, self-contained circuit breaker module we don't
 * modify), so this is a documented duplication, not a shared import — keep
 * the two values in sync by hand if the real cap default ever changes.
 */
const AI_DAILY_CALL_CAP_DEFAULT = 10_000;
/** Bound on distinct users scanned per table by detectPlaidProductRatchet. */
const RATCHET_SCAN_LIMIT = 500;
/** Bound on households scanned per run by checkHouseholdMargin — ordered by
 *  aggregate account count DESC (highest-cost households first) before this
 *  LIMIT, so truncation past this many households drops the cheapest ones,
 *  never an arbitrary DB-order slice. A log.warn fires at exactly this many
 *  rows (possible truncation — no silent caps, per repo rule). */
const HOUSEHOLD_MARGIN_SCAN_LIMIT = 500;
/** Bound on orphan candidates fetched per run by detectOrphanedPlaidItems.
 *  No ORDER BY is needed (every candidate gets re-checked regardless of
 *  rank), but the fetch is still capped so a large backlog can't make the
 *  per-candidate isEntitledToApp fan-out unbounded. A log.warn fires at
 *  exactly this many rows (possible truncation — no silent caps). */
const ORPHAN_CANDIDATES_LIMIT = 300;
/** Concurrency for the per-candidate isEntitledToApp re-check in
 *  detectOrphanedPlaidItems. isEntitledToApp is 3-4 sequential D1 queries
 *  per candidate, so a plain sequential loop over ORPHAN_CANDIDATES_LIMIT
 *  candidates serializes hundreds of round trips; chunked Promise.all bounds
 *  concurrent fan-out to DB_CORE instead of either fully sequential (slow)
 *  or fully parallel (a query storm). */
const ORPHAN_ENTITLEMENT_CHUNK_SIZE = 10;
/** Lookback for detectUnknownItemWebhooks. Wide enough that a quiet Item
 *  (Plaid can go days between pushes on a low-activity account) still shows
 *  up, short enough that an Item Plaid support has since removed ages out of
 *  the alert on its own instead of needing manual bookkeeping. */
const UNKNOWN_ITEM_WEBHOOK_WINDOW_DAYS = 14;
/** Bound on distinct item_ids pulled per run by detectUnknownItemWebhooks.
 *  A log.warn fires at exactly this many rows (possible truncation — no
 *  silent caps, per repo rule). */
const UNKNOWN_ITEM_SCAN_LIMIT = 500;

function currentPeriodMonth(): string {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

// ── Threshold checks ─────────────────────────────────────────────────────────

async function checkPlaidItems(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const row = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS n FROM plaid_items WHERE status = 'active'")
    .first<{ n: number }>();
  const count = row?.n ?? 0;
  writeMetric(env, "cost.plaid_items", { value: count });
  // Conservative blended per-account rate (rates.otherCost = the Plus-tier
  // rate) — this check doesn't know each account's tier, so it assumes the
  // worst case rather than understating spend.
  const rates = resolvePlaidCostRates(env);
  for (const t of PLAID_ITEM_TRIPWIRES) {
    if (count >= t) {
      alerts.push({
        metric:    "plaid_items_count",
        threshold: t,
        observed:  count,
        subject:   `Plaid Items crossed ${t.toLocaleString()}`,
        body:      `<p>You now have <strong>${count.toLocaleString()}</strong> active Plaid Items, crossing the ${t.toLocaleString()} tripwire. Re-evaluate the per-Item Plaid contract — at up to $${rates.otherCost.toFixed(2)}/account (conservative estimate, assumes Plus-tier product adders) and ~4 accounts/Item, this is roughly <strong>$${(count * 4 * rates.otherCost).toFixed(0)}/mo</strong> in Plaid spend.</p>`,
      });
    }
  }
}

async function checkEmailUsage(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const month = currentPeriodMonth();
  const row = await env.DB_AUDIT
    .prepare("SELECT count FROM email_send_counters WHERE period_month = ? LIMIT 1")
    .bind(month)
    .first<{ count: number }>();
  const count = row?.count ?? 0;
  const planLimit = resendPlanLimit(env as unknown as { RESEND_PLAN_LIMIT?: string });
  const pct = count / planLimit;
  writeMetric(env, "cost.email_sends", { value: count, value2: Math.round(pct * 100) });
  if (pct >= RESEND_USAGE_THRESHOLD) {
    alerts.push({
      metric:    "email_usage_pct",
      threshold: RESEND_USAGE_THRESHOLD,
      observed:  pct,
      subject:   `Resend usage at ${Math.round(pct * 100)}% of plan`,
      body:      `<p>You've sent <strong>${count.toLocaleString()}</strong> emails this month against a plan limit of ${planLimit.toLocaleString()}. At ${Math.round(pct * 100)}% utilization, plan to upgrade Resend before the cap.</p>`,
    });
  }
}

/**
 * Cloudflare Email Sending health + usage (provider split 2026-07-07).
 * Reads the counters bumped by the consumer's sendQueuedEmail:
 * `email_cf_sent:<YYYY-MM>` (digest sends that went out via Cloudflare) and
 * `email_cf_failed:<YYYY-MM-DD>` (Cloudflare failures that fell back to
 * Resend). Two tripwires: 80% of the included 3k/mo quota (informational —
 * overage is only $0.35/1k), and a failure count that means the Cloudflare
 * path is broken and everything is silently riding the Resend fallback.
 *
 * TRANSITION (through 2026-08): the write path for both counters moved from
 * a racy KV get-then-put to the atomic `ops_counters` D1 UPSERT (same key
 * strings — see lib/ops-counters.ts). The KV value FREEZES at the deploy
 * that flips the writer; D1 accumulates everything from that point on. These
 * are accumulating period counters (monthly / daily), so the correct read
 * during the transition is d1 + legacyKv — SUM, not max — otherwise whatever
 * volume landed in KV before the cutover silently drops off the count. Drop
 * the `+ legacyKv` term after 2026-08 once every relevant KV key (45d/3d TTL
 * — see queue-consumer.ts) has rolled off.
 */
// Exported for direct unit testing (same rationale as checkHouseholdMargin above) —
// the D1/legacy-KV transition read (fix #3, perf audit 2026-07-10) is easiest
// to verify against a mocked CostAlertEnv rather than only through the full
// checkCostThresholds orchestration.
export async function checkCloudflareEmail(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const month = currentPeriodMonth();
  const sentKey = `email_cf_sent:${month}`;
  const [d1Sent, legacyKvSent] = await Promise.all([
    readOpsCounter(env.DB_CORE, sentKey),
    env.KV_CACHE.get(sentKey),
  ]);
  const sent = d1Sent + (Number(legacyKvSent ?? "0") || 0);
  const pct = sent / CF_EMAIL_INCLUDED_QUOTA;
  writeMetric(env, "cost.cf_email_sends", { value: sent, value2: Math.round(pct * 100) });
  if (pct >= CF_EMAIL_USAGE_THRESHOLD) {
    alerts.push({
      metric:    "cf_email_usage_pct",
      threshold: CF_EMAIL_USAGE_THRESHOLD,
      observed:  pct,
      subject:   `Cloudflare email usage at ${Math.round(pct * 100)}% of included quota`,
      body:      `<p>The consumer worker has sent <strong>${sent.toLocaleString()}</strong> digest emails via Cloudflare Email Sending this month against the ${CF_EMAIL_INCLUDED_QUOTA.toLocaleString()} included on Workers Paid. Past the quota Cloudflare bills $0.35/1,000 — roughly <strong>$${Math.max(0, ((sent - CF_EMAIL_INCLUDED_QUOTA) / 1000) * 0.35).toFixed(2)}</strong> of overage so far. No action needed beyond awareness; this is still ~60% cheaper than Resend overage.</p>`,
    });
  }

  const today        = new Date();
  const yesterday     = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const todayKey      = `email_cf_failed:${today.toISOString().slice(0, 10)}`;
  const yesterdayKey  = `email_cf_failed:${yesterday.toISOString().slice(0, 10)}`;
  const [d1Today, d1Yesterday, legacyKvToday, legacyKvYesterday] = await Promise.all([
    readOpsCounter(env.DB_CORE, todayKey),
    readOpsCounter(env.DB_CORE, yesterdayKey),
    env.KV_CACHE.get(todayKey),
    env.KV_CACHE.get(yesterdayKey),
  ]);
  const failures =
    d1Today     + (Number(legacyKvToday     ?? "0") || 0) +
    d1Yesterday + (Number(legacyKvYesterday ?? "0") || 0);
  writeMetric(env, "cost.cf_email_failures", { value: failures });
  if (failures >= CF_EMAIL_FAILURES_THRESHOLD) {
    alerts.push({
      metric:    "cf_email_failures",
      threshold: CF_EMAIL_FAILURES_THRESHOLD,
      observed:  failures,
      subject:   `Cloudflare email path failing — ${failures} fallbacks in 2 days`,
      body:      `<p><strong>${failures}</strong> digest sends failed on Cloudflare Email Sending in the last two days and fell back to Resend. Nothing was lost — but the split isn't doing its job and every fallback burns Resend plan volume. Check the consumer worker logs for <code>email_cf_send_failed_falling_back</code> (likely causes: E_DAILY_LIMIT_EXCEEDED while the new sender ramps, an unbound EMAIL_SEND binding after a config change, or a beta API change).</p>`,
    });
  }
}

async function checkUsersOverItemThreshold(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const res = await env.DB_CORE
    .prepare(
      `SELECT user_id, COUNT(*) AS items
       FROM plaid_items
       WHERE status = 'active'
       GROUP BY user_id
       HAVING items > ?
       ORDER BY items DESC
       LIMIT 20`,
    )
    .bind(PLAID_ITEMS_PER_USER)
    .all<{ user_id: string; items: number }>();
  const outliers = res.results ?? [];
  if (outliers.length === 0) return;

  const list = outliers
    .map((o) => `<li><code>${o.user_id}</code> — ${o.items} items</li>`)
    .join("");
  alerts.push({
    metric:    "users_over_item_threshold",
    threshold: PLAID_ITEMS_PER_USER,
    observed:  outliers.length,
    subject:   `${outliers.length} user(s) with > ${PLAID_ITEMS_PER_USER} active Plaid Items`,
    body:      `<p>The following users have more than ${PLAID_ITEMS_PER_USER} active Plaid Items — investigate before they multiply your Plaid bill:</p><ul>${list}</ul>`,
  });
}

/**
 * Per-household connected-account check. A household bundles up to
 * MAX_HOUSEHOLD_MEMBERS (2 — a couple, see lib/household.ts) people on ONE
 * subscription, each able to link their own Plaid accounts — so a single
 * paying sub can carry many times the cost of a solo user. checkUsersOverItemThreshold
 * is keyed on user_id and cannot see this, so we aggregate by household scope
 * here. Lists households whose total connected accounts exceed the threshold.
 */
async function checkHouseholdPlaidCost(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const rates = resolvePlaidCostRates(env);
  const res = await env.DB_CORE
    .prepare(
      `SELECT p.household_id AS household_id, COUNT(*) AS accounts
       FROM accounts a
       JOIN profiles p ON p.id = a.user_id
       WHERE a.plaid_item_id IS NOT NULL
         AND a.plaid_item_id IN (SELECT id FROM plaid_items WHERE status = 'active')
         AND p.household_id IS NOT NULL
       GROUP BY p.household_id
       HAVING accounts > ?
       ORDER BY accounts DESC
       LIMIT 20`,
    )
    .bind(HOUSEHOLD_ACCOUNTS_THRESHOLD)
    .all<{ household_id: string; accounts: number }>();
  const outliers = res.results ?? [];
  if (outliers.length === 0) return;

  const list = outliers
    .map(
      (o) =>
        `<li><code>${o.household_id}</code> — ${o.accounts} accounts ≈ $${(o.accounts * rates.otherCost).toFixed(2)}/mo Plaid (conservative estimate) on one sub</li>`,
    )
    .join("");
  alerts.push({
    metric:    "household_plaid_accounts",
    threshold: HOUSEHOLD_ACCOUNTS_THRESHOLD,
    observed:  outliers.length,
    subject:   `${outliers.length} household(s) over ${HOUSEHOLD_ACCOUNTS_THRESHOLD} connected accounts`,
    body:      `<p>These households have more than ${HOUSEHOLD_ACCOUNTS_THRESHOLD} connected Plaid accounts riding on a single subscription — their Plaid cost may be eating the subscription margin. Review for sub-sharing or unusually large households:</p><ul>${list}</ul>`,
  });
}

/**
 * Margin-based household check — the ACTIONABLE complement to the count-based
 * one above. Rather than alerting on a raw account count, it estimates each
 * household's Plaid $/mo from its actual product mix AND resolved plan tier
 * (base rate on every account; the Recurring adder on every account and the
 * Investments adder on investment accounts ONLY for a Plus-tier household —
 * both products are Plus-gated, see lib/plaid/cost-model.ts) and flags
 * households whose estimated cost reaches HOUSEHOLD_MARGIN_ALERT_FRACTION of
 * their TIER'S net revenue (Base $8.99 vs Plus $15.64) — i.e. the households
 * actually LOSING money, not just the big ones. Tier resolves from the
 * household OWNER's subscription (mirrors lib/billing/tier.ts's cold path);
 * unresolvable (no owner subscriptions row) conservatively falls back to
 * Base pricing, so the alarm never fires LATER than it should. This is the
 * signal that matters: a 25-account Base household of cheap depository
 * accounts may still be fine, while a 16-account Plus household heavy on
 * investment accounts can be underwater.
 */
// Exported (like detectOrphanedPlaidItems below) so it's directly unit-
// testable with a mocked D1 env, rather than only through the full
// checkCostThresholds orchestration.
export async function checkHouseholdMargin(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const rates = resolvePlaidCostRates(env);

  const res = await env.DB_CORE
    .prepare(
      `SELECT p.household_id AS household_id,
              s.status AS owner_status, s.plan_tier AS owner_plan_tier,
              SUM(CASE WHEN a.type = 'investment' THEN 1 ELSE 0 END) AS invest_accounts,
              SUM(CASE WHEN a.type != 'investment' THEN 1 ELSE 0 END) AS other_accounts
       FROM accounts a
       JOIN profiles p           ON p.id = a.user_id
       JOIN plaid_items pi       ON pi.id = a.plaid_item_id
       JOIN households h         ON h.id = p.household_id
       LEFT JOIN subscriptions s ON s.user_id = h.owner_id
       WHERE pi.status = 'active'
         AND p.household_id IS NOT NULL
       GROUP BY p.household_id
       ORDER BY COUNT(*) DESC
       LIMIT ?`,
    )
    .bind(HOUSEHOLD_MARGIN_SCAN_LIMIT)
    .all<{
      household_id: string; owner_status: string | null; owner_plan_tier: string | null;
      invest_accounts: number; other_accounts: number;
    }>();
  const householdRows = res.results ?? [];
  if (householdRows.length === HOUSEHOLD_MARGIN_SCAN_LIMIT) {
    log.warn("household_margin_candidates_truncated", { limit: HOUSEHOLD_MARGIN_SCAN_LIMIT });
  }

  const negative = householdRows
    .map((r) => {
      // No resolvable owner sub → conservatively treat as Base (lower net
      // revenue trips the alarm earlier, never later — see docstring above).
      const isPlus = isGrantingPlusTier({ status: r.owner_status, plan_tier: r.owner_plan_tier });
      const tierRates: PlaidCostRates = {
        ...rates,
        otherCost:  isPlus ? rates.otherCostPlus  : rates.otherCostBase,
        investCost: isPlus ? rates.investCostPlus : rates.investCostBase,
        netRevenue: isPlus ? rates.netRevenuePlus : rates.netRevenueBase,
      };
      return {
        household_id: r.household_id,
        tier:         isPlus ? ("plus" as const) : ("base" as const),
        accounts:     (r.invest_accounts ?? 0) + (r.other_accounts ?? 0),
        estCost:      estimateHouseholdPlaidCost(r.other_accounts ?? 0, r.invest_accounts ?? 0, tierRates),
        tierRates,
      };
    })
    .filter((r) => isHouseholdMarginNegative(r.estCost, r.tierRates))
    .sort((a, b) => b.estCost - a.estCost)
    .slice(0, 20);

  writeMetric(env, "cost.households_margin_negative", { value: negative.length });
  if (negative.length === 0) return;

  const list = negative
    .map((o) => {
      const nr = o.tierRates.netRevenue;
      return `<li><code>${o.household_id}</code> — ${o.tier} tier, ${o.accounts} accounts ≈ <strong>$${o.estCost.toFixed(2)}/mo</strong> Plaid vs $${nr.toFixed(2)} net revenue (margin ${(((nr - o.estCost) / nr) * 100).toFixed(0)}%)</li>`;
    })
    .join("");
  alerts.push({
    metric:    "household_margin_negative",
    threshold: HOUSEHOLD_MARGIN_ALERT_FRACTION,
    observed:  negative.length,
    subject:   `${negative.length} household(s) Plaid-margin negative`,
    body:      `<p>These households' estimated Plaid cost has reached or exceeded their net subscription revenue — they're losing money on aggregation. This is the actionable signal (cost vs revenue, by product mix AND plan tier — the Recurring/Investments adders only apply to Plus households; a household with no resolvable owner subscription is conservatively treated as Base), not just a raw account count. Consider per-seat household pricing or a tighter cap:</p><ul>${list}</ul><p style="font-size:12px;color:#5B7567">Cost model — Base: $${rates.otherCostBase.toFixed(2)}/non-investment + $${rates.investCostBase.toFixed(2)}/investment account vs $${rates.netRevenueBase.toFixed(2)} net/sub. Plus: $${rates.otherCostPlus.toFixed(2)}/non-investment + $${rates.investCostPlus.toFixed(2)}/investment account vs $${rates.netRevenuePlus.toFixed(2)} net/sub.</p>`,
  });
}

/**
 * Detect Plaid Items belonging to users whose subscription is cancelled —
 * we're paying Plaid for an Item we will never sync. Inserts each new orphan
 * into `plaid_orphaned_items` (idempotent on the daily detected_at) so the
 * admin can resolve them at /admin/orphaned-items.
 *
 * Alerts the admin only when *new* orphans appear today.
 */
export async function detectOrphanedPlaidItems(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  // Store Plaid's external `item_id` (NOT the internal pi.id) so this matches
  // the stale-items detector — the orphan-resolution revoke matches on either,
  // but keeping both detectors consistent avoids future drift. Pull the extra
  // sub columns so we can re-check entitlement below without a second read.
  const res = await env.DB_CORE
    .prepare(
      `SELECT pi.item_id AS plaid_item_id, pi.user_id,
              s.status AS subscription_status, s.trial_ends_at,
              s.current_period_ends_at, s.entitlement_lost_at
       FROM plaid_items pi
       JOIN subscriptions s ON s.user_id = pi.user_id
       WHERE pi.status = 'active'
         AND s.status IN ('cancelled', 'paused')
         AND NOT EXISTS (
           SELECT 1 FROM plaid_orphaned_items poi
           WHERE poi.plaid_item_id = pi.item_id AND poi.resolved_at IS NULL
         )
       LIMIT ?`,
    )
    .bind(ORPHAN_CANDIDATES_LIMIT)
    .all<{
      plaid_item_id: string; user_id: string; subscription_status: string;
      trial_ends_at: string | null; current_period_ends_at: string | null;
      entitlement_lost_at: string | null;
    }>();
  const candidates = res.results ?? [];
  if (candidates.length === ORPHAN_CANDIDATES_LIMIT) {
    log.warn("orphan_candidates_truncated", { limit: ORPHAN_CANDIDATES_LIMIT });
  }
  if (candidates.length === 0) return;

  // A cancelled/paused OWN subscription does NOT make the Item an orphan: the
  // owner may still be fully entitled to the app via coach / household-owner /
  // sponsored-seat coverage (a sponsored-seat client's personal sub is commonly
  // lapsed while the coach pays; a member who cancelled after joining a
  // household still rides the owner's sub). Filing those as orphans would
  // mislead an admin into revoking a live, entitled bank connection. Re-check
  // with the reaper's centralized isEntitledToApp — the SAME gate logic — rather
  // than re-deriving entitlement in SQL here, which is exactly the drift
  // checkReaperHealth's note warns against.
  //
  // isEntitledToApp is 3-4 sequential D1 queries per candidate, so a plain
  // sequential loop over up to ORPHAN_CANDIDATES_LIMIT candidates would
  // serialize hundreds of round trips. Chunk into small concurrent batches
  // instead — bounded fan-out to DB_CORE rather than fully sequential (slow)
  // or fully parallel (a query storm). Chunks run in order and each chunk's
  // Promise.all preserves per-item order, so `orphans` ends up in the same
  // order as `candidates`.
  const orphans: typeof candidates = [];
  for (let i = 0; i < candidates.length; i += ORPHAN_ENTITLEMENT_CHUNK_SIZE) {
    const chunk = candidates.slice(i, i + ORPHAN_ENTITLEMENT_CHUNK_SIZE);
    const entitled = await Promise.all(
      chunk.map((c) => {
        const ownSub: OwnSubRow = {
          status:                 c.subscription_status as OwnSubRow["status"],
          trial_ends_at:          c.trial_ends_at,
          current_period_ends_at: c.current_period_ends_at,
          entitlement_lost_at:    c.entitlement_lost_at,
        };
        return isEntitledToApp(env, c.user_id, ownSub).catch(() => false);
      }),
    );
    for (let j = 0; j < chunk.length; j++) {
      if (!entitled[j]) orphans.push(chunk[j]!);
    }
  }

  writeMetric(env, "cost.plaid_orphans", { value: orphans.length });
  if (orphans.length === 0) return;

  let inserted = 0;
  for (const row of orphans) {
    const id = `${row.plaid_item_id}-${today}`;
    const result = await env.DB_CORE
      .prepare(
        `INSERT OR IGNORE INTO plaid_orphaned_items
         (id, plaid_item_id, user_id, subscription_status)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(id, row.plaid_item_id, row.user_id, row.subscription_status)
      .run();
    if ((result.meta?.changes ?? 0) > 0) inserted++;
  }

  if (inserted > 0) {
    alerts.push({
      metric:    "plaid_orphans_detected",
      threshold: 1,
      observed:  inserted,
      subject:   `${inserted} new orphaned Plaid Item(s) detected`,
      body:      `<p><strong>${inserted}</strong> Plaid Item(s) belong to users with cancelled or paused subscriptions. We're paying for them but never syncing. Resolve at /admin/orphaned-items.</p>`,
    });
  }
}

/**
 * Detect ACTIVE Plaid Items with zero accounts — "zombie" husks. A re-link
 * repoints accounts onto a new Item and revokes the vacated one at exchange
 * time (app/api/plaid/exchange), but if that best-effort revoke fails the old
 * Item lingers: active, billed per (zero) accounts at Plaid's minimum, firing
 * webhooks that only dead-letter. The existing orphan detector only catches
 * Items owned by CANCELLED/PAUSED users; a zombie owned by an active,
 * subscribed user was previously unmonitored (the gap the spec admits). This
 * sweep is subscription-agnostic — any active Item with no accounts is a leak.
 * Files them into plaid_orphaned_items (status 'zero_accounts') for the admin
 * revoke UI, idempotent on the daily detected_at.
 */
async function detectZeroAccountItems(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const res = await env.DB_CORE
    .prepare(
      `SELECT pi.item_id AS plaid_item_id, pi.user_id
       FROM plaid_items pi
       WHERE pi.status = 'active'
         AND pi.item_id NOT LIKE 'demo-%'
         AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.plaid_item_id = pi.id)
         AND NOT EXISTS (
           SELECT 1 FROM plaid_orphaned_items poi
           WHERE poi.plaid_item_id = pi.item_id AND poi.resolved_at IS NULL
         )`,
    )
    .all<{ plaid_item_id: string; user_id: string }>();
  const candidates = res.results ?? [];
  writeMetric(env, "cost.plaid_zombie_items", { value: candidates.length });
  if (candidates.length === 0) return;

  let inserted = 0;
  for (const row of candidates) {
    const id = `${row.plaid_item_id}-${today}`;
    const result = await env.DB_CORE
      .prepare(
        `INSERT OR IGNORE INTO plaid_orphaned_items
         (id, plaid_item_id, user_id, subscription_status)
         VALUES (?, ?, ?, 'zero_accounts')`,
      )
      .bind(id, row.plaid_item_id, row.user_id)
      .run();
    if ((result.meta?.changes ?? 0) > 0) inserted++;
  }

  if (inserted > 0) {
    alerts.push({
      metric:    "plaid_zombie_items_detected",
      threshold: 1,
      observed:  inserted,
      subject:   `${inserted} zero-account Plaid Item(s) detected`,
      body:      `<p><strong>${inserted}</strong> active Plaid Item(s) have zero accounts — likely zombie husks from a re-link whose vacated-Item revoke failed. We're billed for them and they only fire dead-letter webhooks. Resolve at /admin/orphaned-items.</p>`,
    });
  }
}

/**
 * Detect Items that are live at PLAID but have no `plaid_items` row here —
 * the inverse of every other detector in this file, and the only class we
 * cannot fix ourselves.
 *
 * How one happens: /api/plaid/exchange creates a billable Item at Plaid the
 * moment the public-token exchange succeeds. If a later step fails before the
 * row is persisted, the access_token is discarded with it — and with no token
 * we can never call /item/remove. The route has released these itself since
 * 2026-06-24 (`releaseOrphanedItem`), so this detector covers Items stranded
 * BEFORE that fix plus any future path that drops a token.
 *
 * Why it needs its own alert: the only symptom was noise. Plaid keeps pushing
 * webhooks forever, each one used to leave a 'received' event that
 * reconciliation turned into a doomed sync job — visible as repeating
 * `plaid_item_not_found_skip` warnings. Now that both of those are resolved
 * at the source, a stranded Item would bill silently, so it has to be
 * asserted rather than inferred from log churn.
 *
 * Detect-only, and deliberately NOT filed into plaid_orphaned_items: that
 * table requires a user_id and feeds the admin revoke UI, whose whole action
 * is /item/remove with a stored token. Offering "revoke" for an Item we hold
 * no token for would only ever fail. Removal has to go through Plaid support.
 */
export async function detectUnknownItemWebhooks(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const since = new Date(Date.now() - UNKNOWN_ITEM_WEBHOOK_WINDOW_DAYS * 86_400_000).toISOString();
  const res = await env.DB_AUDIT
    .prepare(
      `SELECT item_id, COUNT(*) AS n, MAX(received_at) AS last_seen
       FROM webhook_events
       WHERE source = 'plaid' AND item_id IS NOT NULL AND received_at >= ?
       GROUP BY item_id
       LIMIT ?`,
    )
    .bind(since, UNKNOWN_ITEM_SCAN_LIMIT)
    .all<{ item_id: string; n: number; last_seen: string }>();
  const seen = res.results ?? [];
  if (seen.length === UNKNOWN_ITEM_SCAN_LIMIT) {
    log.warn("unknown_item_scan_truncated", { limit: UNKNOWN_ITEM_SCAN_LIMIT });
  }
  if (seen.length === 0) return;

  // Cross-DB, so this can't be a JOIN. Match on item_id regardless of status:
  // a 'disconnected' row still means we hold the token and already revoked.
  const ids = seen.map((r) => r.item_id);
  const owned = await env.DB_CORE
    .prepare(`SELECT item_id FROM plaid_items WHERE item_id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<{ item_id: string }>();
  const ownedIds = new Set((owned.results ?? []).map((r) => r.item_id));

  const unknown = seen.filter((r) => !ownedIds.has(r.item_id));
  writeMetric(env, "cost.plaid_unknown_item_webhooks", { value: unknown.length });
  if (unknown.length === 0) return;

  const list = unknown
    .map((r) => `<li><code>${r.item_id}</code> — ${r.n} webhook(s), last ${r.last_seen}</li>`)
    .join("");
  log.warn("plaid_unknown_item_webhooks", { count: unknown.length, itemIds: unknown.map((r) => r.item_id) });
  alerts.push({
    metric:    "plaid_unknown_item_webhooks",
    threshold: 1,
    observed:  unknown.length,
    subject:   `${unknown.length} Plaid Item(s) billing with no local record`,
    body:      `<p>Plaid is still delivering webhooks for <strong>${unknown.length}</strong> Item(s) we have no <code>plaid_items</code> row for. We hold no access_token, so these can't be revoked from the app — they will keep billing per connected account until <strong>Plaid support removes them</strong>. Send these Item IDs to Plaid and ask them to remove the Items:</p><ul>${list}</ul><p style="font-size:12px;color:#5B7567">Cause: a link that created an Item at Plaid but failed before persisting the row. <code>releaseOrphanedItem</code> in /api/plaid/exchange prevents new ones; anything listed here predates it or hit a path that drops a token. Dedup: once per month per metric.</p>`,
  });
}

/** A connected account row with its mask already DECRYPTED, for the household
 *  duplicate scan. */
export interface DuplicateScanRow {
  household_id:   string;
  institution_id: string;
  mask:           string; // plaintext (decrypted)
  user_id:        string;
  plaid_item_id:  string;
  created_at:     string | null;
}

/**
 * Pure core of the household-duplicate detector: group rows by
 * household + institution + mask, and for every group held by 2+ DISTINCT
 * members keep the EARLIEST member's Item as canonical and flag each later
 * member's Item. Returns `plaid_item_id → user_id` for the Items to flag.
 *
 * Extracted (and exported) so the grouping is unit-testable without a DB.
 */
export function householdDuplicateItemsToFlag(rows: DuplicateScanRow[]): Map<string, string> {
  type Row = { user_id: string; plaid_item_id: string; created_at: string | null };
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${r.household_id}|${r.institution_id}|${r.mask}`;
    const arr = groups.get(key) ?? [];
    arr.push({ user_id: r.user_id, plaid_item_id: r.plaid_item_id, created_at: r.created_at });
    groups.set(key, arr);
  }

  const toFlag = new Map<string, string>(); // plaid_item_id → user_id
  for (const grp of groups.values()) {
    const byMember = new Set(grp.map((r) => r.user_id));
    if (byMember.size < 2) continue;
    const sorted = [...grp].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    const canonicalUser = sorted[0]!.user_id;
    for (const r of sorted) {
      if (r.user_id !== canonicalUser) toFlag.set(r.plaid_item_id, r.user_id);
    }
  }
  return toFlag;
}

/**
 * Pre-existing household duplicates: two members of the same household who each
 * connected the SAME real-world account (same institution + mask). Link-time
 * de-dup (`/api/plaid/exchange`) only catches NEW links — pairs connected before
 * that shipped (or via "Connect anyway") keep double-paying Plaid and
 * double-counting transactions in every household aggregate.
 *
 * Detect-only: flag the LATER member's Item into plaid_orphaned_items
 * ('household_duplicate') for the admin revoke UI. NEVER auto-revoke — picking
 * the wrong side deletes the member who actually relies on that connection, and
 * an Item may also own non-duplicate accounts.
 */
async function detectHouseholdDuplicateAccounts(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const res = await env.DB_CORE
    .prepare(
      `SELECT p.household_id AS household_id, a.institution_id AS institution_id,
              a.mask AS mask, a.user_id AS user_id,
              pi.item_id AS plaid_item_id, a.created_at AS created_at
       FROM accounts a
       JOIN plaid_items pi ON pi.id = a.plaid_item_id
       JOIN profiles p ON p.id = a.user_id
       WHERE p.household_id IS NOT NULL
         AND a.mask IS NOT NULL
         AND a.institution_id IS NOT NULL
         AND pi.status != 'disconnected'
         AND pi.item_id NOT LIKE 'demo-%'`,
    )
    .all<{
      household_id: string; institution_id: string; mask: string;
      user_id: string; plaid_item_id: string; created_at: string | null;
    }>();

  // Decrypt masks (non-deterministic encryption ⇒ group on plaintext), then
  // delegate the grouping to the pure core.
  const decrypted: DuplicateScanRow[] = [];
  for (const r of res.results ?? []) {
    try {
      decrypted.push({ ...r, mask: decryptAccountMask(r.mask) });
    } catch {
      // undecryptable row — skip
    }
  }
  const toFlag = householdDuplicateItemsToFlag(decrypted);

  writeMetric(env, "cost.plaid_household_duplicates", { value: toFlag.size });
  if (toFlag.size === 0) return;

  let inserted = 0;
  for (const [plaidItemId, userId] of toFlag) {
    const id = `${plaidItemId}-${today}`;
    const result = await env.DB_CORE
      .prepare(
        `INSERT OR IGNORE INTO plaid_orphaned_items
         (id, plaid_item_id, user_id, subscription_status)
         VALUES (?, ?, ?, 'household_duplicate')`,
      )
      .bind(id, plaidItemId, userId)
      .run();
    if ((result.meta?.changes ?? 0) > 0) inserted++;
  }

  if (inserted > 0) {
    alerts.push({
      metric:    "plaid_household_duplicates_detected",
      threshold: 1,
      observed:  inserted,
      subject:   `${inserted} duplicate household Plaid connection(s) detected`,
      body:      `<p><strong>${inserted}</strong> Plaid Item(s) appear to duplicate an account another household member already connected (same institution + account). We're billed twice and the transactions double-count in household totals. Review at /admin/orphaned-items — do NOT bulk-revoke (an Item may also own non-duplicate accounts; confirm which member to keep).</p>`,
    });
  }
}

interface RatchetCandidate {
  userId:           string;
  holdingsAccounts: number;
  recurringStreams: number;
}

/**
 * Plaid product-ratchet detector (detect-only, never auto-revoke). Plaid
 * bills subscription PRODUCTS (Investments Holdings, Recurring Transactions)
 * at the ITEM level for as long as the Item exists — a Plus→Base downgrade
 * stops OUR code from calling either product (lib/plaid/investments.ts +
 * lib/plaid/recurring.ts both gate on isPlusTier), but does NOT detach the
 * product at Plaid, which keeps billing per-account regardless. This sweep
 * finds non-Plus users who still have (a) Plaid-sourced investment holdings
 * (account_holdings.source = 'plaid') or (b) any recurring_streams rows — both
 * compound-ledger tables, whose presence is evidence the product is
 * still live on Plaid's side — and emails the admin a list so they can ask
 * Plaid support to detach the product, or have the user disconnect/relink the
 * Item. Detect-only, like detectOrphanedPlaidItems / the household-duplicate
 * detector above: picking the wrong Item to revoke is worse than a manual
 * review.
 *
 * Residue guard (2026-08-01): the rows only prove billing while the user
 * still HAS an Item at Plaid. Disconnect calls /item/remove BEFORE flipping
 * plaid_items to 'disconnected', so a user whose Items are ALL disconnected
 * is not billing — their leftover ledger rows are pre-disconnect residue
 * (the 2026-07-31 false positive: two cancelled Plus-trial users, all Items
 * revoked, flagged daily on residual streams). Such users are skipped.
 * 'needs_reauth' still counts as live: the Item exists at Plaid and bills
 * until revoked.
 *
 * Iterates allLedgerShards(env) (lib/db/ledger.ts) rather than reading
 * env.DB_LEDGER directly — this is cross-user maintenance, exactly the case
 * that helper exists for, and keeps this sweep correct if/when the ledger
 * shards (today it's a single-element array, so behavior is unchanged).
 */
// Exported for direct unit testing (same rationale as checkHouseholdMargin above).
export async function detectPlaidProductRatchet(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const holdingsByUser  = new Map<string, number>();
  const recurringByUser = new Map<string, number>();
  for (const shard of allLedgerShards(env)) {
    const [holdingsRes, recurringRes] = await Promise.all([
      shard
        .prepare(
          `SELECT user_id, COUNT(*) AS n
           FROM account_holdings
           WHERE source = 'plaid'
           GROUP BY user_id
           ORDER BY n DESC
           LIMIT ?`,
        )
        .bind(RATCHET_SCAN_LIMIT)
        .all<{ user_id: string; n: number }>(),
      shard
        .prepare(
          `SELECT user_id, COUNT(*) AS n
           FROM recurring_streams
           GROUP BY user_id
           ORDER BY n DESC
           LIMIT ?`,
        )
        .bind(RATCHET_SCAN_LIMIT)
        .all<{ user_id: string; n: number }>(),
    ]);
    for (const r of holdingsRes.results ?? []) {
      holdingsByUser.set(r.user_id, (holdingsByUser.get(r.user_id) ?? 0) + r.n);
    }
    for (const r of recurringRes.results ?? []) {
      recurringByUser.set(r.user_id, (recurringByUser.get(r.user_id) ?? 0) + r.n);
    }
  }

  const candidateIds = [...new Set([...holdingsByUser.keys(), ...recurringByUser.keys()])];
  if (candidateIds.length === 0) return;

  // account_holdings/recurring_streams live in compound-ledger; subscriptions/
  // households/profiles live in compound-core — no cross-DB JOIN, so
  // batch-resolve tier back on DB_CORE (own sub OR household-owner's sub,
  // mirroring lib/billing/tier.ts's cold path).
  const nonPlusUsers: RatchetCandidate[] = [];
  const CHUNK = 90;
  for (let i = 0; i < candidateIds.length; i += CHUNK) {
    const batch = candidateIds.slice(i, i + CHUNK);
    const ph = batch.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT p.id AS user_id,
                s.status AS status, s.plan_tier AS plan_tier,
                os.status AS owner_status, os.plan_tier AS owner_plan_tier,
                EXISTS (SELECT 1 FROM plaid_items pi
                        WHERE pi.user_id = p.id AND pi.status != 'disconnected')
                  AS has_live_item
         FROM profiles p
         LEFT JOIN subscriptions s  ON s.user_id = p.id
         LEFT JOIN households h     ON h.id = p.household_id
         LEFT JOIN subscriptions os ON os.user_id = h.owner_id
         WHERE p.id IN (${ph})`,
      )
      .bind(...batch)
      .all<{
        user_id: string; status: string | null; plan_tier: string | null;
        owner_status: string | null; owner_plan_tier: string | null;
        has_live_item: number;
      }>();

    for (const row of results ?? []) {
      // All Items disconnected → /item/remove already ran → not billing;
      // the ledger rows are residue (see the residue guard note above). A
      // user with one live Item plus residue from an old one is still
      // flagged — streams can't be attributed per-Item without an
      // account→item map, and over-flagging is the safe side here.
      if (!row.has_live_item) continue;
      const isPlus =
        isGrantingPlusTier({ status: row.status, plan_tier: row.plan_tier }) ||
        isGrantingPlusTier({ status: row.owner_status, plan_tier: row.owner_plan_tier });
      if (isPlus) continue;
      nonPlusUsers.push({
        userId:           row.user_id,
        holdingsAccounts: holdingsByUser.get(row.user_id)  ?? 0,
        recurringStreams: recurringByUser.get(row.user_id) ?? 0,
      });
    }
  }

  writeMetric(env, "cost.plaid_product_ratchet", { value: nonPlusUsers.length });
  if (nonPlusUsers.length === 0) return;

  const shown = nonPlusUsers.slice(0, 20);
  const list = shown
    .map((u) => {
      const parts: string[] = [];
      if (u.holdingsAccounts > 0) parts.push(`${u.holdingsAccounts} Plaid-synced holding row(s)`);
      if (u.recurringStreams > 0) parts.push(`${u.recurringStreams} recurring stream(s)`);
      return `<li><code>${u.userId}</code> — ${parts.join(", ")}</li>`;
    })
    .join("");
  const more = nonPlusUsers.length > shown.length
    ? `<p>...and ${nonPlusUsers.length - shown.length} more.</p>`
    : "";

  alerts.push({
    metric:    "plaid_product_ratchet",
    threshold: 1,
    observed:  nonPlusUsers.length,
    subject:   `${nonPlusUsers.length} non-Plus user(s) still billing Plaid Investments/Recurring`,
    body:      `<p><strong>${nonPlusUsers.length}</strong> user(s) are on Base tier (no Plus sub of their own or via a household owner) but still have Plaid-sourced investment holdings and/or recurring-stream rows — evidence the Investments and/or Recurring Transactions PRODUCT is still active on their Plaid Item and billing (~$0.18/investment-account and ~$0.15/account per month respectively), even though our code stopped calling either product after their Plus→Base downgrade. Plaid bills subscription products at the Item level until explicitly detached — ask Plaid support to detach the product, or have the user disconnect/relink the affected Item(s):</p><ul>${list}</ul>${more}`,
  });
}

/**
 * Home-value (AVM) spend monitor. Counts auto-sync property accounts (each
 * costs one provider lookup per monthly refresh) and surfaces (a) account-count
 * tripwires with estimated $/mo, and (b) per-user outliers. No-op when the
 * integration is off. Manual refreshes add cost on top but are per-user
 * rate-limited; the monthly auto sweep is the dominant, predictable spend.
 */
async function checkHomeValueCost(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  if (env.HOME_VALUE_ENABLED !== "true") return;
  const perLookup = (() => {
    const n = env.HOME_VALUE_COST_PER_LOOKUP ? Number(env.HOME_VALUE_COST_PER_LOOKUP) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : HOME_VALUE_COST_PER_LOOKUP_DEFAULT;
  })();

  const row = await env.DB_CORE
    .prepare(
      `SELECT COUNT(*) AS n FROM accounts
        WHERE home_value_auto_sync = 1 AND home_value_provider IS NOT NULL`,
    )
    .first<{ n: number }>();
  const count = row?.n ?? 0;
  const monthlyUsd = count * perLookup;
  writeMetric(env, "cost.home_value_autosync", { value: count, value2: Math.round(monthlyUsd) });

  for (const t of HOME_VALUE_ACCOUNT_TRIPWIRES) {
    if (count >= t) {
      alerts.push({
        metric:    "home_value_autosync_count",
        threshold: t,
        observed:  count,
        subject:   `Home-value auto-sync crossed ${t.toLocaleString()} properties`,
        body:      `<p>There are now <strong>${count.toLocaleString()}</strong> auto-sync property accounts, crossing the ${t.toLocaleString()} tripwire. At $${perLookup.toFixed(2)}/lookup and one monthly refresh each, that's roughly <strong>$${monthlyUsd.toFixed(0)}/mo</strong> in AVM-provider spend (manual refreshes add a rate-limited amount on top).</p>`,
      });
    }
  }

  // Per-user outlier — a single account holding many auto-sync properties.
  const outliers = await env.DB_CORE
    .prepare(
      `SELECT user_id, COUNT(*) AS n FROM accounts
        WHERE home_value_auto_sync = 1 AND home_value_provider IS NOT NULL
        GROUP BY user_id HAVING n > ?
        ORDER BY n DESC LIMIT 20`,
    )
    .bind(HOME_VALUE_PER_USER_THRESHOLD)
    .all<{ user_id: string; n: number }>();
  const rows = outliers.results ?? [];
  if (rows.length > 0) {
    const list = rows.map((r) => `<li><code>${r.user_id}</code> — ${r.n} properties</li>`).join("");
    alerts.push({
      metric:    "home_value_per_user_outlier",
      threshold: HOME_VALUE_PER_USER_THRESHOLD,
      observed:  rows[0]!.n,
      subject:   `${rows.length} user(s) over ${HOME_VALUE_PER_USER_THRESHOLD} auto-sync properties`,
      body:      `<p>These users have more than ${HOME_VALUE_PER_USER_THRESHOLD} auto-sync property accounts — verify they aren't abusing the AVM lookups:</p><ul>${list}</ul>`,
    });
  }
}

function aiCallsCounterKey(date: Date): string {
  return `ai:calls:${date.toISOString().slice(0, 10)}`;
}

function resolveAiDailyCallCap(env: CostAlertEnv): number {
  const n = env.AI_DAILY_CALL_CAP ? Number(env.AI_DAILY_CALL_CAP) : NaN;
  return Number.isFinite(n) && n > 0 ? n : AI_DAILY_CALL_CAP_DEFAULT;
}

/**
 * Workers AI daily-call-cap tripwire. lib/ai/budget.ts is the runtime circuit
 * breaker every AI feature routes through (withAiBudget/withUserBudget) — it
 * tracks a UTC-day counter `ai:calls:<YYYY-MM-DD>` against AI_DAILY_CALL_CAP
 * (default 10,000) and silently serves each feature's deterministic fallback
 * once the cap is hit, so nothing breaks at 100%. This check reads that SAME
 * counter/cap (kept in sync by hand — see AI_DAILY_CALL_CAP_DEFAULT's comment)
 * purely to ALERT the admin at 80% utilization on today's OR yesterday's
 * count, so a runaway loop / retry storm / prompt-injection-amplified fan-out
 * is caught before every AI surface degrades for the rest of the day.
 *
 * TRANSITION (through 2026-08): the counter's write path moved from a racy
 * KV get-then-put to the atomic `ops_counters` D1 UPSERT (lib/ai/budget.ts /
 * lib/ops-counters.ts) — same key strings. The deploy that flips the writer
 * lands mid-day, so for a day straddling that boundary some calls landed in
 * the legacy KV key and the rest in D1. Read both per day and take the max —
 * a conservative "at least this many" floor for what's otherwise a peak-style
 * gauge (this check already takes max(today, yesterday), not a sum, to catch
 * a spike). Remove the `, legacyKv` term after 2026-08 once the KV keys (25h
 * TTL) have fully rolled off.
 */
// Exported for direct unit testing (same rationale as checkHouseholdMargin above).
export async function checkAiUsage(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const cap = resolveAiDailyCallCap(env);
  const today     = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const todayKey     = aiCallsCounterKey(today);
  const yesterdayKey = aiCallsCounterKey(yesterday);
  const [d1Today, d1Yesterday, legacyKvToday, legacyKvYesterday] = await Promise.all([
    readOpsCounter(env.DB_CORE, todayKey),
    readOpsCounter(env.DB_CORE, yesterdayKey),
    env.KV_CACHE.get(todayKey),
    env.KV_CACHE.get(yesterdayKey),
  ]);
  const todayCount     = Math.max(d1Today,     parseInt(legacyKvToday     ?? "0", 10) || 0);
  const yesterdayCount = Math.max(d1Yesterday, parseInt(legacyKvYesterday ?? "0", 10) || 0);
  const peak = Math.max(todayCount, yesterdayCount);
  const pct  = cap > 0 ? peak / cap : 0;
  writeMetric(env, "cost.ai_calls", { value: peak, value2: Math.round(pct * 100) });

  if (pct >= AI_USAGE_THRESHOLD) {
    alerts.push({
      metric:    "ai_usage_pct",
      threshold: AI_USAGE_THRESHOLD,
      observed:  pct,
      subject:   `Workers AI usage at ${Math.round(pct * 100)}% of the daily cap`,
      body:      `<p>The Workers AI daily-call budget (lib/ai/budget.ts) hit <strong>${peak.toLocaleString()}</strong> call(s) against a cap of ${cap.toLocaleString()} (today: ${todayCount.toLocaleString()}, yesterday: ${yesterdayCount.toLocaleString()}) — ${Math.round(pct * 100)}% utilization. Every AI surface already has a deterministic fallback, so nothing breaks at 100%, but investigate before features start silently degrading (a runaway loop, retry storm, or prompt-injection-amplified fan-out are the usual causes).</p>`,
    });
  }
}

async function checkD1Size(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const cached = await env.KV_CACHE.get<{ bytes: number; at: string }>("metrics:dbSizeBytes", "json");
  if (!cached?.bytes) return;

  if (cached.bytes >= D1_SHARD_BYTES) {
    alerts.push({
      metric:    "d1_size_shard_needed",
      threshold: D1_SHARD_BYTES,
      observed:  cached.bytes,
      subject:   `D1 size at ${(cached.bytes / 1024 ** 3).toFixed(2)} GB — shard now`,
      body:      `<p>Aggregate D1 size is <strong>${(cached.bytes / 1024 ** 3).toFixed(2)} GB</strong>, past the 9.5 GB shard threshold. Begin the user-hash sharding work on compound-ledger immediately to stay under the 10 GB ceiling.</p>`,
    });
  } else if (cached.bytes >= D1_WARN_BYTES) {
    alerts.push({
      metric:    "d1_size_warn",
      threshold: D1_WARN_BYTES,
      observed:  cached.bytes,
      subject:   `D1 size at ${(cached.bytes / 1024 ** 3).toFixed(2)} GB`,
      body:      `<p>Aggregate D1 size is <strong>${(cached.bytes / 1024 ** 3).toFixed(2)} GB</strong>, past the 8 GB warning threshold. Verify retention is running and plan the sharding work before 9.5 GB.</p>`,
    });
  }
}

/**
 * Plaid Enrich health check. Fires when too many merchant_intelligence
 * rows have piled up in 'failed' status — usually means Plaid is down,
 * we hit a rate limit, or the credentials are misconfigured. Threshold
 * is intentionally low (5+ failed rows that haven't been retried in 7
 * days) so a real outage surfaces fast.
 *
 * Also stashes the enrich-coverage % into KV for the /admin dashboard:
 *   metrics:enrichCoverage = { ok, pending, failed, disabled, total, at }
 */
const ENRICH_FAILURE_THRESHOLD = 5;

async function checkEnrichFailures(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const row = await env.DB_CACHE
    .prepare(
      `SELECT
         SUM(CASE WHEN enrich_status = 'ok'       THEN 1 ELSE 0 END) AS ok_count,
         SUM(CASE WHEN enrich_status = 'pending'  THEN 1 ELSE 0 END) AS pending_count,
         SUM(CASE WHEN enrich_status = 'failed'   THEN 1 ELSE 0 END) AS failed_count,
         SUM(CASE WHEN enrich_status = 'disabled' THEN 1 ELSE 0 END) AS disabled_count,
         COUNT(*) AS total
       FROM merchant_intelligence`,
    )
    .first<{ ok_count: number; pending_count: number; failed_count: number; disabled_count: number; total: number }>();
  if (!row) return;

  writeMetric(env, "cost.enrich_coverage", {
    value:  row.ok_count       ?? 0,
    value2: row.failed_count   ?? 0,
    label1: "ok_vs_failed",
  });

  // Stash coverage stats for the admin dashboard (cheap KV write, 24h TTL
  // since the next daily cron will refresh).
  await env.KV_CACHE
    .put(
      "metrics:enrichCoverage",
      JSON.stringify({
        ok:       row.ok_count       ?? 0,
        pending:  row.pending_count  ?? 0,
        failed:   row.failed_count   ?? 0,
        disabled: row.disabled_count ?? 0,
        total:    row.total          ?? 0,
        at:       new Date().toISOString(),
      }),
      { expirationTtl: 24 * 60 * 60 },
    )
    .catch((err) => log.warn("kv_put_enrich_metrics_failed", { err }));

  if ((row.failed_count ?? 0) >= ENRICH_FAILURE_THRESHOLD) {
    alerts.push({
      metric:    "enrich_failures",
      threshold: ENRICH_FAILURE_THRESHOLD,
      observed:  row.failed_count,
      subject:   `${row.failed_count} Enrich failures stacking up`,
      body:      `<p><strong>${row.failed_count}</strong> rows in merchant_intelligence sit in <code>enrich_status='failed'</code>. Drain cron will not retry them. Check Plaid status + credentials; clear by setting status back to 'pending' once root cause is fixed.</p>`,
    });
  }
}

/**
 * Transaction-archival stall detector. `archiveOldTransactions` (daily.ts)
 * writes `metrics:archiveHealth` every run; this check alerts when the ledger
 * archive has stopped moving rows — the failure mode the sharding runbook
 * warns about ("a stalled archive looks identical to organic growth"), which
 * would otherwise surface only as the 8 GB size warning months later.
 *
 * Two failure shapes:
 *   • stalled — the cron ran but archived 0 of an existing backlog for
 *     ARCHIVE_STALL_DAYS consecutive nights (every group failing: R2 down,
 *     schema drift, poison rows).
 *   • stale — the record stopped being written (archival crashing before its
 *     health write). Missing entirely is NOT alerted: cron-not-running is the
 *     heartbeat check's job, and a fresh env has no record yet.
 *
 * Note: archival and this check run in the same Promise.allSettled, so the
 * record read here may be from the *previous* night's run — a one-day lag,
 * immaterial at this cadence.
 */
const ARCHIVE_STALL_DAYS     = 2;
const ARCHIVE_STALE_HOURS    = 48;

export interface ArchiveHealth {
  stalledDays:     number;
  groupsProcessed: number;
  rowsArchived:    number;
  groupsRemaining: number;
  at:              string; // ISO timestamp of the run that wrote the record
}

/** Pure evaluation, exported for tests. */
export function evaluateArchiveHealth(
  health: ArchiveHealth | null,
  now: Date = new Date(),
): "ok" | "stalled" | "stale" {
  if (!health) return "ok"; // never written — heartbeat check owns "cron not running"
  const ageHours = (now.getTime() - new Date(health.at).getTime()) / 3_600_000;
  if (ageHours >= ARCHIVE_STALE_HOURS) return "stale";
  if (health.stalledDays >= ARCHIVE_STALL_DAYS) return "stalled";
  return "ok";
}

async function checkArchiveStall(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const health = await env.KV_CACHE.get<ArchiveHealth>("metrics:archiveHealth", "json");
  const verdict = evaluateArchiveHealth(health);
  if (verdict === "ok") return;

  if (verdict === "stalled") {
    alerts.push({
      metric:    "archive_stalled",
      threshold: ARCHIVE_STALL_DAYS,
      observed:  health!.stalledDays,
      subject:   `Transaction archival stalled ${health!.stalledDays} nights — backlog ${health!.groupsRemaining} groups`,
      body:      `<p>The nightly ledger archive has run <strong>${health!.stalledDays}</strong> nights in a row without archiving anything, while <strong>${health!.groupsRemaining}</strong> (user, month) groups sit past the 24-month cutoff. Every group in the batch is failing — check <code>archive_user_month_failed</code> in the worker logs (R2 outage, schema drift, poison rows). Left unfixed, compound-ledger grows toward the 10 GB D1 cap and the size alarm will look like organic growth (docs/ledger-sharding-runbook.md).</p>`,
    });
  } else {
    alerts.push({
      metric:    "archive_health_stale",
      threshold: ARCHIVE_STALE_HOURS,
      observed:  Math.round((Date.now() - new Date(health!.at).getTime()) / 3_600_000),
      subject:   `Transaction archival health record stale (last write ${health!.at})`,
      body:      `<p>The nightly ledger archive hasn't written its health record since <strong>${health!.at}</strong> (over ${ARCHIVE_STALE_HOURS}h). The archive task is likely throwing before completing — check <code>transactions_archive_failed</code> in the worker logs. A silently dead archive lets compound-ledger grow unchecked toward the 10 GB D1 cap.</p>`,
    });
  }
}

/**
 * Existing-user budget-setup migration monitor (migration 0089). Counts
 * consumers with an app-granting subscription (active/trialing/past_due) who
 * completed ACCOUNT onboarding but have NO active budget_setup row and have
 * not yet been shown the /app/welcome-back interstitial. These users self-
 * migrate on next login (the dashboard guard redirects them) — this check is
 * visibility only, never an auto-migration. Household members riding on an
 * owner's subscription have no subscriptions row of their own and aren't
 * counted; the dashboard guard still covers them.
 *
 * Daily metric write; the admin email rides the standard once-per-month
 * (metric, threshold) dedup.
 */
async function checkUsersWithoutBudgetSetup(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT COUNT(*) AS n
       FROM profiles p
       WHERE (p.role IS NULL OR p.role NOT IN ('coach','admin'))
         AND p.onboarding_completed_at IS NOT NULL
         AND p.setup_prompted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM budget_setup bs
           WHERE bs.user_id = p.id AND bs.archived_at IS NULL
         )
         AND EXISTS (
           SELECT 1 FROM subscriptions s
           WHERE s.user_id = p.id AND s.status IN ('active','trialing','past_due')
         )`,
    )
    .first<{ n: number }>();
  const count = row?.n ?? 0;
  writeMetric(env, "budget.users_without_setup", { value: count });
  if (count > 0) {
    alerts.push({
      metric:    "users_without_budget_setup",
      threshold: 1,
      observed:  count,
      subject:   `${count} active user(s) without budget setup`,
      body:      `<p><strong>${count}</strong> user(s) with an active subscription predate the budget-method system and have no <code>budget_setup</code> row. They will be shown the welcome-back interstitial on next login (no action needed unless the number stops shrinking — that means they aren't logging in, or the interstitial is broken).</p>`,
    });
  }
}

/**
 * Entitlement-reaper health monitor. The reaper (lib/billing/entitlement-reaper,
 * run daily on the MAIN worker via /api/jobs/reap-entitlements) is what stops us
 * paying Plaid per-account for users who can no longer reach the app (cancelled /
 * past_due / paused past grace, or expired trial). It writes `metrics:reaperHealth`
 * to the shared KV on every run. This check is the backstop that catches the
 * reaper itself silently breaking — the failure mode where dead accounts quietly
 * accrue Plaid cost again.
 *
 * Two failure shapes (mirrors checkArchiveStall):
 *   • stale — the record stopped being written (the daily dispatch is broken:
 *     missing MAIN_APP/JOBS_TRIGGER_SECRET binding, route 500, cron not firing).
 *     Missing entirely is NOT alerted — a fresh env has no record yet, same as
 *     archive health.
 *   • failing — the last run reported revoke failures (failed > 0): Plaid
 *     /item/remove erroring, or the prod-no-client misconfig. Those users keep
 *     billing until the next successful run.
 *
 * Note: we deliberately do NOT re-derive "which live Plaid items belong to
 * lapsed users" in SQL here — that requires the full isEntitledToApp check
 * (coach/household/sponsored-seat coverage, some of it cross-DB) that the reaper
 * already centralizes. Reading its self-reported health avoids duplicating —
 * and drifting from — that entitlement logic.
 */
const REAPER_STALE_HOURS = 48;

export interface ReaperHealth {
  scanned: number;
  skipped: number;
  warned:  number;
  revoked: number;
  failed:  number;
  at:      string; // ISO timestamp of the run that wrote the record
}

/** Pure evaluation, exported for tests. Mirrors evaluateArchiveHealth: a stale
 *  record (reaper stopped running) outranks failures (an old failure count is
 *  not current evidence). A missing record is OK — heartbeat owns "not running". */
export function evaluateReaperHealth(
  health: ReaperHealth | null,
  now: Date = new Date(),
): "ok" | "stale" | "failing" {
  if (!health) return "ok";
  const ageHours = (now.getTime() - new Date(health.at).getTime()) / 3_600_000;
  if (ageHours >= REAPER_STALE_HOURS) return "stale";
  if (health.failed > 0) return "failing";
  return "ok";
}

async function checkReaperHealth(env: CostAlertEnv, alerts: Alert[]): Promise<void> {
  const health = await env.KV_CACHE.get<ReaperHealth>("metrics:reaperHealth", "json");
  const verdict = evaluateReaperHealth(health);
  if (verdict === "ok") return;

  const ageHours = (Date.now() - new Date(health!.at).getTime()) / 3_600_000;

  if (verdict === "stale") {
    alerts.push({
      metric:    "reaper_health_stale",
      threshold: REAPER_STALE_HOURS,
      observed:  Math.round(ageHours),
      subject:   `Entitlement reaper hasn't run since ${health!.at}`,
      body:      `<p>The daily entitlement reaper last wrote its health record at <strong>${health!.at}</strong> (over ${REAPER_STALE_HOURS}h ago). The daily dispatch is likely broken — check the consumer's 09:00 cron, the <code>MAIN_APP</code> binding + <code>JOBS_TRIGGER_SECRET</code> secret, and <code>/api/jobs/reap-entitlements</code> in the main-worker logs. While it's down, Plaid Items for cancelled / lapsed / expired-trial users are NOT being revoked — we keep paying Plaid per-account for them.</p>`,
    });
  } else {
    alerts.push({
      metric:    "reaper_revoke_failures",
      threshold: 1,
      observed:  health!.failed,
      subject:   `Entitlement reaper failed to revoke ${health!.failed} user(s)`,
      body:      `<p>The last entitlement-reaper run (<strong>${health!.at}</strong>) revoked ${health!.revoked} but <strong>failed on ${health!.failed}</strong>. Those users' Plaid Items are still active and still billing. Check <code>reap_revoke_failed</code> / <code>prod_revocation_no_client</code> in the main-worker logs (Plaid <code>/item/remove</code> erroring, or the Plaid client missing in prod).</p>`,
    });
  }
}

// ── Delivery ─────────────────────────────────────────────────────────────────

async function hasAlertFired(
  env:       CostAlertEnv,
  metric:    string,
  threshold: number,
  month:     string,
): Promise<boolean> {
  const row = await env.DB_AUDIT
    .prepare("SELECT 1 FROM cost_alert_history WHERE metric = ? AND threshold = ? AND period_month = ? LIMIT 1")
    .bind(metric, threshold, month)
    .first<{ 1: number }>();
  return row !== null;
}

async function recordAlertFired(
  env:      CostAlertEnv,
  alert:    Alert,
  month:    string,
): Promise<void> {
  const id = `${alert.metric}-${alert.threshold}-${month}`;
  await env.DB_AUDIT
    .prepare(
      `INSERT OR IGNORE INTO cost_alert_history
       (id, metric, threshold, observed, period_month)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(id, alert.metric, alert.threshold, alert.observed, month)
    .run();
}

// Exported for direct unit testing (same rationale as checkHouseholdMargin).
export async function sendAlertEmail(env: CostAlertEnv, alert: Alert): Promise<void> {
  // Cost alerts are prod-only signals — the dev worker runs against sandbox
  // Plaid and dev-shaped data, so its numbers are noise, not spend
  // (2026-08-01). This narrows the admin-alert exemption from the dev
  // outbound guard: standard suppression incl. the ALLOW_DEV_OUTBOUND
  // escape hatch, while heartbeat/daily/audit-integrity admin mail stays
  // exempt. History + metrics still record so dedup behaves identically.
  if (suppressOutboundMessaging(env.ENVIRONMENT)) {
    log.info("cost_alert_email_suppressed_non_prod", { metric: alert.metric });
    return;
  }
  await sendAdminAlert(
    env,
    "cost-alert",
    alert.subject,
    alert.body,
    "Sent by the daily cost-alert cron. Dedup: this alert fires at most once per month per (metric, threshold).",
  );
}

// ── Entry point ──────────────────────────────────────────────────────────────

export async function checkCostThresholds(env: CostAlertEnv): Promise<void> {
  const alerts: Alert[] = [];
  const month = currentPeriodMonth();

  await Promise.allSettled([
    checkPlaidItems(env, alerts),
    checkEmailUsage(env, alerts),
    checkCloudflareEmail(env, alerts),
    checkUsersOverItemThreshold(env, alerts),
    checkHouseholdPlaidCost(env, alerts),
    checkHouseholdMargin(env, alerts),
    detectOrphanedPlaidItems(env, alerts),
    detectZeroAccountItems(env, alerts),
    detectUnknownItemWebhooks(env, alerts),
    detectHouseholdDuplicateAccounts(env, alerts),
    detectPlaidProductRatchet(env, alerts),
    checkD1Size(env, alerts),
    checkEnrichFailures(env, alerts),
    checkArchiveStall(env, alerts),
    checkReaperHealth(env, alerts),
    checkUsersWithoutBudgetSetup(env, alerts),
    checkHomeValueCost(env, alerts),
    checkAiUsage(env, alerts),
  ]);

  for (const alert of alerts) {
    try {
      if (await hasAlertFired(env, alert.metric, alert.threshold, month)) continue;
      await sendAlertEmail(env, alert);
      await recordAlertFired(env, alert, month);
      log.info("alert_fired", { metric: alert.metric, threshold: alert.threshold, observed: alert.observed });
      writeMetric(env, "cost.alert_fired", {
        value:  alert.observed,
        value2: alert.threshold,
        label1: alert.metric,
      });
    } catch (err) {
      log.error("alert_delivery_failed", { metric: alert.metric, err });
    }
  }
}
