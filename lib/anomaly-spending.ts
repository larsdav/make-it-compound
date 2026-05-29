/**
 * Post-sync spending-anomaly detection.
 *
 * After every successful Plaid sync we compare this month's spending per
 * category against the user's 3-month average. Categories ≥ 25% above the
 * average fire a notification, narrated by Workers AI (`narrateAnomaly`)
 * so the user sees one friendly sentence instead of raw deltas.
 *
 * Idempotent — `notify()` coalesces unread duplicates by (user, type), so
 * a sync that fires twice in a row won't double up.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { narrateAnomaly } from "@/lib/ai/anomaly-narration";
import { notify } from "@/lib/notifications";
import { createAdminClient } from "@/lib/auth/admin";
import { sendUnusualActivityEmail } from "@/lib/email";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { logger } from "@/lib/log";

const log = logger.child({ module: "anomaly-spending" });

const THRESHOLD_PERCENT = 25;
const MIN_CURRENT_CENTS = 5000;  // $50 — ignore noise on tiny categories
const MIN_AVERAGE_CENTS = 2000;  // need a real baseline to compare against

interface CategoryAggRow {
  category_id: string;
  current_cents: number;
  prev_3mo_cents: number;
}

export async function detectAndNotifySpendingAnomalies(userId: string): Promise<void> {
  try {
    const env = await getEnvAsync();

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const threeMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1)).toISOString().slice(0, 10);

    // Compare household-aggregate spending against the household's
    // 3-month average. Notifications still fan out per household member
    // below (the notification table's coalesce-by-(user,type) prevents
    // duplicates if multiple member syncs fire the same anomaly).
    const scope = await getHouseholdReadScope(userId, env);
    const txnSc = householdScopeSql(scope, "t.user_id");
    // Exclude transfer-kind categories — a savings move spike isn't a spending anomaly.
    const transferIds = await getTransferCategoryIds(userId, env);
    const xSc = transferExclusionClause(transferIds);
    // The helper's "category_id" column needs to be qualified for this query.
    const xSql = xSc.sql.replace(/category_id/g, "t.category_id");

    // Aggregate by category_id in DB_LEDGER. D1 has no cross-DB joins, so
    // category names are fetched from DB_CORE in a second query below.
    const { results } = await env.DB_LEDGER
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

    const triggered: { category: string; pct: number; narration: string }[] = [];

    for (const row of results ?? []) {
      const cat = catMap.get(row.category_id);
      if (!cat || cat.is_income || cat.kind === "transfer") continue;

      const averageMonthly = row.prev_3mo_cents / 3;
      const pct = Math.round(((row.current_cents - averageMonthly) / averageMonthly) * 100);
      if (pct < THRESHOLD_PERCENT) continue;

      const body = await narrateAnomaly(
        {
          category: cat.name,
          percentAbove: pct,
          currentSpend: row.current_cents,
          averageSpend: averageMonthly,
        },
        env,
      );

      // Fan out the in-app notification to EVERY household member.
      // notify() coalesces duplicates per-user by (user, type), so two
      // syncs in quick succession won't pile up.
      await Promise.all(scope.userIds.map((memberId) => notify({
        userId: memberId,
        type:   "spending_anomaly",
        title:  `${cat.name} spending is up this month`,
        body,
        actionUrl: "/app/transactions",
        metadata:  { category: cat.name, percentAbove: pct, currentCents: row.current_cents },
      })));

      triggered.push({ category: cat.name, pct, narration: body });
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
        await Promise.all(scope.userIds.map(async (memberId) => {
          const { data } = await admin.auth.admin.getUserById(memberId);
          const email = data.user?.email;
          if (!email) return;
          await sendUnusualActivityEmail({ email, category, detail });
        }));
      } catch (err) {
        log.error("email_send_failed", { err });
      }
    }
  } catch (err) {
    log.error("detection_failed", { err });
  }
}
