/**
 * Post-sync spending-anomaly detection.
 *
 * After every successful Plaid sync we compare this month's spending per
 * category against the user's 3-month average. Categories ≥ 25% above the
 * average fire a notification, narrated by Workers AI
 * (`generateAnomalyNarration` — method-aware, framed in the user's budget
 * method) so the user sees one friendly sentence instead of raw deltas.
 *
 * Idempotent — `notify()` coalesces unread duplicates by (user, type), so
 * a sync that fires twice in a row won't double up.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { isTransientD1Error } from "@/lib/db/session-db";
import { generateAnomalyNarration } from "@/lib/ai/summaries";
import { notify, existingNotificationIds } from "@/lib/notifications";
import { getNotificationPrefs } from "@/lib/notification-prefs";
import { createAdminClient } from "@/lib/auth/admin";
import { sendSpendingAnomalyEmail } from "@/lib/email";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { sha256Hex } from "@/lib/crypto";
import { logger } from "@/lib/log";

const log = logger.child({ module: "anomaly-spending" });

const MIN_CURRENT_CENTS = 5000;  // $50 — ignore noise on tiny categories
const MIN_AVERAGE_CENTS = 2000;  // need a real baseline to compare against

// Escalation tiers (% over the 3-month average). A category alerts once at
// the first band it crosses, then again only when it later crosses a HIGHER
// band — so a category that keeps climbing within a month re-pings instead of
// being silenced by the first crossing, but a category hovering around one
// band doesn't spam. The lowest tier (25) is the detection floor. Highest-
// first so we pick the top band crossed. Dedupe is keyed by
// (member, month, category, tier).
const ESCALATION_TIERS = [100, 50, 25] as const;

/** The highest escalation band `pct` has crossed, or null if below the floor. */
function tierFor(pct: number): number | null {
  for (const tier of ESCALATION_TIERS) {
    if (pct >= tier) return tier;
  }
  return null;
}

interface CategoryAggRow {
  category_id: string;
  current_cents: number;
  prev_3mo_cents: number;
}

export async function detectAndNotifySpendingAnomalies(userId: string): Promise<void> {
  try {
    const env = await getEnvAsync();

    // Method gate: Pay Yourself First deliberately has NO transaction
    // categories — its budget page hides them entirely (CLAUDE.md / specs:
    // "PYF has no transaction categories… the simplicity is intentional"). A
    // per-category spending anomaly would name a category ("Gym") the user
    // can't see anywhere in their PYF UI, and the PYF narration even leaks it
    // despite being told not to. PYF users instead get the available-to-spend
    // pace alert from checkBudgetThresholds, which has the same gate. Mirror
    // it here so the anomaly path can't contradict the PYF screen. Best-effort:
    // a method-resolution failure falls through to normal category detection.
    const methodCtx = await getMethodPageContext(env, userId).catch(() => null);
    if (methodCtx && framedMethod(methodCtx) === "pay_yourself_first") return;

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const threeMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1)).toISOString().slice(0, 10);

    // Compare household-aggregate spending against the household's
    // 3-month average. Notifications still fan out per household member
    // below (the notification table's coalesce-by-(user,type) prevents
    // duplicates if multiple member syncs fire the same anomaly).
    const scope = await getHouseholdReadScope(userId, env);
    const txnSc = householdScopeSql(scope, "t.user_id");
    // Exclude transfer-kind categories — a savings move spike isn't a spending
    // anomaly. Household transfer+reward exclusion (canonical helper) matches
    // the household txn aggregate, so the OTHER member's transfers don't fire a
    // false anomaly.
    const xSc = await cashflowExclusionClauseForUsers(scope.userIds, env);
    // The helper's "category_id" column needs to be qualified for this query.
    const xSql = xSc.sql.replace(/category_id/g, "t.category_id");

    // Aggregate by category_id in DB_LEDGER. D1 has no cross-DB joins, so
    // category names are fetched from DB_CORE in a second query below.
    const { results } = await ledgerForUser(userId, env)
      .prepare(
        `SELECT
           t.category_id,
           COALESCE(SUM(CASE WHEN t.date >= ? THEN t.amount_cents ELSE 0 END), 0) AS current_cents,
           COALESCE(SUM(CASE WHEN t.date >= ? AND t.date < ? THEN t.amount_cents ELSE 0 END), 0) AS prev_3mo_cents
         FROM transactions t
         WHERE ${txnSc.whereClause}
           AND t.date >= ?
           AND t.amount_cents > 0
           AND t.category_id IS NOT NULL${xSql}
         GROUP BY t.category_id
         HAVING current_cents >= ? AND prev_3mo_cents >= ?`,
      )
      .bind(monthStart, threeMonthsAgo, monthStart, ...txnSc.binds, threeMonthsAgo, ...xSc.binds, MIN_CURRENT_CENTS, MIN_AVERAGE_CENTS * 3)
      .all<CategoryAggRow>();

    // Fetch names + metadata from DB_CORE for the matched category IDs.
    const catIds = (results ?? []).map((r) => r.category_id);
    const catMap = new Map<string, { name: string; is_income: number; kind: string }>();
    if (catIds.length > 0) {
      const ph = catIds.map(() => "?").join(",");
      const catRows = await env.DB_CORE
        .prepare(`SELECT id, name, is_income, kind FROM categories WHERE id IN (${ph})`)
        .bind(...catIds)
        .all<{ id: string; name: string; is_income: number; kind: string }>();
      for (const c of catRows.results ?? []) catMap.set(c.id, c);
    }

    const triggered: { category: string; pct: number; tier: number; narration: string }[] = [];

    for (const row of results ?? []) {
      const cat = catMap.get(row.category_id);
      if (!cat || cat.is_income || cat.kind === "transfer") continue;

      const averageMonthly = row.prev_3mo_cents / 3;
      const pct = Math.round(((row.current_cents - averageMonthly) / averageMonthly) * 100);
      const tier = tierFor(pct);
      if (tier === null) continue;

      // Resolve the per-member dedupe ids FIRST and find which members
      // haven't already been notified at this escalation tier this month.
      // The notification + email + AI narration are all dedup'd per
      // (member, month, category, tier), so a re-sync that doesn't cross a
      // higher band would discard them anyway — narrating before this check
      // meant paying for a Workers AI call on every sync only to throw the
      // result away. Skip the whole category when every member is already
      // covered at this tier. Crossing a HIGHER band later yields a new tier
      // and thus a fresh alert.
      const monthKey = monthStart.slice(0, 7); // YYYY-MM
      const members = await Promise.all(scope.userIds.map(async (memberId) => ({
        memberId,
        dedupeId: `spend_anom_${await sha256Hex(`${memberId}|${monthKey}|${row.category_id}|t${tier}`)}`,
      })));
      // One batched existence check for all members instead of a query each.
      const alreadyNotified = await existingNotificationIds(members.map((m) => m.dedupeId), env);
      const pending = members.filter((m) => !alreadyNotified.has(m.dedupeId));
      if (pending.length === 0) continue; // already notified this month — no AI call needed

      // Method-aware framing (Sprint 3): resolved from the syncing user —
      // the narration is computed once per household anomaly, and members
      // share a budget in practice.
      const body = await generateAnomalyNarration(env, userId, {
        category:          cat.name,
        percentAbove:      pct,
        currentSpendCents: row.current_cents,
        averageSpendCents: averageMonthly,
      });

      // Fan out the in-app notification to the members who don't yet have it.
      // Deterministic id keeps it once-per-(member, month, category, tier) so
      // it can't reappear after read/dismiss, and a higher band later still
      // gets through. Mirrors the bill_due pattern in the bills cron.
      await Promise.all(pending.map(({ memberId, dedupeId }) => notify({
        userId: memberId,
        type:   "spending_anomaly",
        title:  `${cat.name} spending is up this month`,
        body,
        actionUrl: "/app/transactions",
        metadata:  { category: cat.name, percentAbove: pct, currentCents: row.current_cents, tier },
        dedupeId,
      }, env)));

      triggered.push({ category: cat.name, pct, tier, narration: body });
    }

    // Email every household member when something fired. Cheap (Resend
    // batch) and the alert is a household-level signal — anyone in the
    // family should be able to act on it.
    if (triggered.length > 0) {
      try {
        const admin = createAdminClient();
        const top = triggered[0]!;
        const detail = triggered.length === 1
          ? `${top.narration} (up ${top.pct}% from your 3-month average)`
          : `${top.category} is up ${top.pct}% and ${triggered.length - 1} other categor${triggered.length - 1 === 1 ? "y is" : "ies are"} also trending high.`;
        const category = triggered.length === 1 ? top.category : "Spending up across categories";
        // Tier signature folds into the email's monthly idempotency key so a
        // category crossing a higher band later in the month sends a fresh
        // email, while a re-sync at the same set of tiers stays deduped.
        // Sorted category|tier pairs make it order-independent.
        const tierSig = triggered
          .map((t) => `${t.category}t${t.tier}`)
          .sort()
          .join(",");
        await Promise.all(scope.userIds.map(async (memberId) => {
          // Respect the per-member email opt-out. The in-app bell notification
          // above is gated separately (inapp_anomaly_enabled) inside notify().
          const prefs = await getNotificationPrefs(env.DB_CORE, memberId);
          if (!prefs.emailAnomalyEnabled) return;
          const { data } = await admin.auth.admin.getUserById(memberId);
          const email = data.user?.email;
          if (!email) return;
          await sendSpendingAnomalyEmail({ email, category, detail, tierSig });
        }));
      } catch (err) {
        log.error("email_send_failed", { err });
      }
    }
  } catch (err) {
    // A transient D1 backend blip ("D1_ERROR: internal error") is self-healing:
    // the next sync re-runs detection, and notify()'s per-(member, month,
    // category, tier) dedup makes the missed alert fire then with no
    // duplication. Log it at warn (tail only, not Sentry) so it doesn't page as
    // an Issue; real failures stay at error. Mirrors checkBudgetThresholds —
    // both run off the same sync and hit the same blip together.
    if (isTransientD1Error(err)) {
      log.warn("detection_transient", { userId, err });
    } else {
      log.error("detection_failed", { userId, err });
    }
  }
}
