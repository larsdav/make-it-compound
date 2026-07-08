/**
 * Proactive budget-threshold alerts (Spec 1).
 *
 * After a Plaid sync lands new spending, we re-evaluate the live month's budget
 * envelopes and drop a bell + push alert for any category that has crossed the
 * user's configured warning share (or gone over). The whole delivery path is
 * the existing notify() pipeline (in-app bell + NotificationHub WebSocket + FCM
 * native push), so this module only has to decide WHICH categories crossed and
 * fire one idempotent notify() per (tier, category, month).
 *
 * Two tiers, both gated by the single `inapp_budget_alerts_enabled` master
 * toggle (see lib/notification-prefs):
 *   • warning — spend crossed `budget_alert_threshold_pct` (50–99) of envelope.
 *   • over    — spend crossed 100% of envelope.
 * A threshold of 100 means "over-budget only" — the warning tier never fires.
 *
 * Idempotency: notify()'s deterministic-id mode keys each alert by
 * `budget-<tier>-<categoryId>-<YYYY-MM>`, so a category fires at most once per
 * tier per month no matter how many syncs land after it crosses. Crossing the
 * warning line and later going over are two separate one-shots.
 *
 * Envelope semantics MUST match the budget page (amount_cents + rollover_cents,
 * transfer- and one-off-excluded, refunds netted, floored at 0) so the alert
 * can never disagree with what the row shows. The persisted `rollover_cents` snapshot may
 * still be 0 until the user first opens the new month (the page backfills it),
 * which makes alerts marginally more eager that month — an acceptable, documented
 * trade vs. recomputing the carry here.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { isTransientD1Error } from "@/lib/db/session-db";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { loadSplitsInRange } from "@/lib/transactions/splits";
import {
  getHouseholdReadScope,
  householdScopeSql,
  getHouseholdKey,
  sharedResourceWhere,
} from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { getNotificationPrefs } from "@/lib/notification-prefs";
import { notify } from "@/lib/notifications";
import { fmtCents } from "@/lib/format";
import { logger } from "@/lib/log";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { computePayYourselfFirstActivityForUsers } from "@/lib/budget-methods/pay-yourself-first/setup";

const log = logger.child({ module: "budget.threshold-alerts" });

export type BudgetAlertTier = "warning" | "over";

/**
 * Pure tier decision. Returns the alert tier a category has reached, or null
 * when it's still under the warning line (or has no real envelope).
 *
 *   • `over`    when spend > 100% of envelope (strictly over — matches the
 *               budget page's `spent > budgetAmt` row math; spend landing
 *               exactly on the limit is at 100%, not over).
 *   • `warning` when spend ≥ thresholdPct% of envelope AND thresholdPct < 100.
 *   • `null`    otherwise, or when the envelope is non-positive.
 */
export function budgetAlertTier(
  spentCents: number,
  envelopeCents: number,
  thresholdPct: number,
): BudgetAlertTier | null {
  if (envelopeCents <= 0) return null;
  const ratio = spentCents / envelopeCents;
  if (ratio > 1) return "over";
  if (thresholdPct < 100 && ratio >= thresholdPct / 100) return "warning";
  return null;
}

/** Deterministic notify() id — one alert per (tier, category, month). */
export function budgetAlertDedupeId(
  tier: BudgetAlertTier,
  categoryId: string,
  month: string, // "YYYY-MM"
): string {
  return `budget-${tier}-${categoryId}-${month}`;
}

interface BudgetRow {
  category_id: string;
  amount_cents: number;
  rollover_cents: number;
}
interface SpendRow {
  category_id: string | null;
  amount_cents: number;
}

/**
 * Evaluate the syncing user's live-month budgets and fire any newly-crossed
 * threshold alerts. Safe to call after every sync that landed new spend — the
 * notify() dedup makes repeat calls within a month no-ops. Fail-soft: any error
 * is logged and swallowed so an alert miss never breaks the sync.
 */
export async function checkBudgetThresholds(userId: string, env: CompoundEnv): Promise<void> {
  try {
    const prefs = await getNotificationPrefs(env.DB_CORE, userId);
    if (!prefs.inappBudgetAlertsEnabled) return;
    const thresholdPct = prefs.budgetAlertThresholdPct;

    const now = new Date();
    const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const monthStart = `${month}-01`;
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0))
      .toISOString()
      .slice(0, 10);

    // Method gate (method-aware surfaces): Pay Yourself First deliberately
    // has no category envelopes — its budget page hides them — so an
    // envelope alert would contradict the screen it deep-links to. PYF users
    // instead get ONE available-to-spend pace alert per tier per month,
    // computed with the same helper the PYF dashboard uses so the push can
    // never disagree with the page. Every other method keeps envelope
    // alerts (their envelope rows remain live surfaces). Best-effort: a
    // method-resolution failure falls back to envelope alerts.
    const methodCtx = await getMethodPageContext(env, userId).catch(() => null);
    if (methodCtx && framedMethod(methodCtx) === "pay_yourself_first" && methodCtx.setup) {
      const available = methodCtx.setup.payYourselfFirstData.available_to_spend_cents;
      if (available <= 0) return;
      const activity = (
        await computePayYourselfFirstActivityForUsers([methodCtx.budgetOwnerId], env, monthStart)
      ).get(methodCtx.budgetOwnerId);
      const spent = activity?.spentCents ?? 0;
      const tier = budgetAlertTier(spent, available, thresholdPct);
      if (!tier) return;

      const pct = Math.round((spent / available) * 100);
      const overBy = spent - available;
      await notify({
        userId,
        type: tier === "over" ? "budget_threshold_over" : "budget_threshold_warning",
        dedupeId: budgetAlertDedupeId(tier, "pyf", month),
        title:
          tier === "over"
            ? `💸 You've spent past this month's available amount`
            : `💸 You're at ${pct}% of this month's available amount`,
        body:
          tier === "over"
            ? `You've spent ${fmtCents(spent)} of the ${fmtCents(available)} available after your savings — ${fmtCents(overBy)} over. Your savings target stays untouched; just something to know.`
            : `You've spent ${fmtCents(spent)} of the ${fmtCents(available)} available after your savings this month.`,
        actionUrl: "/app/budget",
        metadata: { spentCents: spent, limitCents: available, pct, method: "pay_yourself_first" },
      }, env);
      return;
    }

    const scope = await getHouseholdReadScope(userId, env);
    const { householdId } = await getHouseholdKey(userId, env);
    const budgetScope = sharedResourceWhere(householdId, userId);
    const tSc = householdScopeSql(scope, "user_id");
    // Household-scoped exclusion to match the household-scoped spend sum (tSc):
    // a viewer-only list lets the other member's transfers read as category
    // spend and fire false "over budget" alerts (the 2026-06-28 household bug).
    const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);
    const xSc = budgetSpendExclusionClause(transferIds);

    const [budgetsRes, spendRes, categories, splitRows] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT category_id, amount_cents, rollover_cents
           FROM budgets WHERE ${budgetScope.sql} AND month = ?`,
        )
        .bind(...budgetScope.binds, monthStart)
        .all<BudgetRow>(),
      ledgerForUser(userId, env)
        .prepare(
          `SELECT category_id, amount_cents FROM transactions
           WHERE ${tSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
        )
        .bind(...tSc.binds, monthStart, monthEnd, ...xSc.binds)
        .all<SpendRow>(),
      getCategoriesForScope(scope.userIds, env),
      // Split shares live in transaction_splits under a NULL-category parent, so
      // the direct spend sum above misses them. Fold them in like the budget
      // page (excludeOneOffs) or a category pushed to/over its envelope purely
      // by splits never crosses here — the three surfaces must never diverge.
      loadSplitsInRange(env, scope.userIds, monthStart, monthEnd, { excludeOneOffs: true }),
    ]);

    const budgets = budgetsRes.results ?? [];
    if (budgets.length === 0) return;

    const catById = new Map(categories.map((c) => [c.id, c]));

    // Net spend per category — refunds (negative rows in an expense category)
    // reduce the total; floor at 0. Income categories never count as spend.
    const spendByCat: Record<string, number> = {};
    for (const row of spendRes.results ?? []) {
      if (!row.category_id) continue;
      if (catById.get(row.category_id)?.is_income) continue;
      spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
    }
    // Split shares (transfer- and income-excluded, mirroring the budget page).
    for (const row of splitRows) {
      if (!row.category_id) continue;
      if (transferIds.includes(row.category_id)) continue;
      if (catById.get(row.category_id)?.is_income) continue;
      spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
    }

    for (const b of budgets) {
      const cat = catById.get(b.category_id);
      if (!cat || cat.is_income) continue;
      const envelope = b.amount_cents + (b.rollover_cents ?? 0);
      const spent = Math.max(spendByCat[b.category_id] ?? 0, 0);
      const tier = budgetAlertTier(spent, envelope, thresholdPct);
      if (!tier) continue;

      const icon = cat.icon ?? "📊";
      const name = cat.name;
      const pct = Math.round((spent / envelope) * 100);
      const overBy = spent - envelope;

      await notify({
        userId,
        type: tier === "over" ? "budget_threshold_over" : "budget_threshold_warning",
        dedupeId: budgetAlertDedupeId(tier, b.category_id, month),
        title:
          tier === "over"
            ? `${icon} ${name} is over budget`
            : `${icon} ${name} is at ${pct}% of budget`,
        body:
          tier === "over"
            ? `You've spent ${fmtCents(spent)} of your ${fmtCents(envelope)} ${name} budget — ${fmtCents(overBy)} over. Tap to cover it from another category.`
            : `You've spent ${fmtCents(spent)} of your ${fmtCents(envelope)} ${name} budget this month.`,
        // The over-budget alert deep-links straight into the cover flow
        // (Spec 2); the warning tier just opens the budget.
        actionUrl: tier === "over" ? `/app/budget?cover=${b.category_id}` : "/app/budget",
        metadata: { categoryId: b.category_id, spentCents: spent, limitCents: envelope, pct },
      }, env);

      // Contextual find-a-coach nudge (2026-06-12): a category going OVER in
      // 3+ of the last 4 months is exactly the moment a human helps more
      // than another alert. Best-effort — never let it break the alert path.
      if (tier === "over") {
        await maybeCoachNudge(env, userId, b.category_id, name, month).catch((err) =>
          log.warn("coach_nudge_failed", { userId, err }),
        );
      }
    }
  } catch (err) {
    // A transient D1 backend blip (e.g. "D1_ERROR: internal error") is
    // self-healing here: the sync isn't broken, and the next sync re-evaluates
    // this month with notify()'s deterministic dedup making the missed alert
    // fire then with no duplication. Log it at warn (tail only, not Sentry) so
    // it doesn't page as an Issue; real failures stay at error.
    if (isTransientD1Error(err)) {
      log.warn("threshold_check_transient", { userId, err });
    } else {
      log.error("threshold_check_failed", { userId, err });
    }
  }
}

// ── Contextual find-a-coach nudge ───────────────────────────────────────────
//
// Trigger: the same category has hit the OVER tier in ≥3 of the last 4
// months (counted from the threshold alerts' own deterministic notification
// ids — `budget-over-<categoryId>-<YYYY-MM>` — so no new bookkeeping table).
// Skipped for users already connected to a coach, and for users who
// dismissed it (KV `coach_nudge_dismissed:<userId>`, dismiss-is-forever like
// the PYF upgrade prompt). notify()'s deterministic-id mode makes it
// once-ever per category. This is the consumer→coach flywheel signal —
// measure it via the `coach_directory_contextual_nudge` event.

/** Months (YYYY-MM) covering the trailing `n` months including `month`. */
function trailingMonths(month: string, n: number): string[] {
  const [y, m] = month.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const idx = (y! * 12 + (m! - 1)) - i;
    out.push(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}

const COACH_NUDGE_MONTHS_WINDOW = 4;
const COACH_NUDGE_MONTHS_REQUIRED = 3;

async function maybeCoachNudge(
  env: CompoundEnv,
  userId: string,
  categoryId: string,
  categoryName: string,
  month: string,
): Promise<void> {
  // Dismiss-is-forever.
  const dismissed = await env.KV_CACHE.get(`coach_nudge_dismissed:${userId}`);
  if (dismissed) return;

  // Already coached → the coach IS the intervention.
  const connected = await env.DB_CORE
    .prepare("SELECT 1 AS x FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
    .bind(userId)
    .first<{ x: number }>();
  if (connected) return;

  // ≥3 of the trailing 4 months over in this category (incl. this one).
  const months = trailingMonths(month, COACH_NUDGE_MONTHS_WINDOW);
  const ids = months.map((m) => budgetAlertDedupeId("over", categoryId, m));
  const placeholders = ids.map(() => "?").join(",");
  const countRow = await env.DB_NOTIFS
    .prepare(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND id IN (${placeholders})`)
    .bind(userId, ...ids)
    .first<{ n: number }>();
  if ((countRow?.n ?? 0) < COACH_NUDGE_MONTHS_REQUIRED) return;

  // notify()'s dedup returns the id even for an already-seen row, so check
  // existence ourselves to fire the analytics event exactly once.
  const already = await env.DB_NOTIFS
    .prepare("SELECT 1 AS x FROM notifications WHERE user_id = ? AND id = ? LIMIT 1")
    .bind(userId, `coach-nudge-${categoryId}`)
    .first<{ x: number }>();
  if (already) return;

  const sent = await notify({
    userId,
    type: "system",
    dedupeId: `coach-nudge-${categoryId}`,
    title: `Want a second set of eyes on ${categoryName}?`,
    body: `${categoryName} has gone over budget ${COACH_NUDGE_MONTHS_REQUIRED}+ months running. Sometimes a human helps more than another alert — Compound coaches offer free intro calls.`,
    actionUrl: "/app/find-a-coach",
    metadata: { subtype: "coach_nudge", categoryId },
  }, env);

  if (sent) {
    const { track } = await import("@/lib/analytics/track");
    track(env as never, "coach_directory_contextual_nudge", {
      userId,
      metadata: { monthsOver: String(countRow?.n ?? 0) },
    });
  }
}
