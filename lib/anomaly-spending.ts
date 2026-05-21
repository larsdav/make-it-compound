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

const THRESHOLD_PERCENT = 25;
const MIN_CURRENT_CENTS = 5000;  // $50 — ignore noise on tiny categories
const MIN_AVERAGE_CENTS = 2000;  // need a real baseline to compare against

interface CategoryRow {
  category: string;
  current_cents: number;
  prev_3mo_cents: number;
}

export async function detectAndNotifySpendingAnomalies(userId: string): Promise<void> {
  try {
    const env = await getEnvAsync();

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const threeMonthsAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1)).toISOString().slice(0, 10);

    const { results } = await env.DB_LEDGER
      .prepare(
        `SELECT
           c.name AS category,
           COALESCE(SUM(CASE WHEN t.date >= ? THEN t.amount_cents ELSE 0 END), 0) AS current_cents,
           COALESCE(SUM(CASE WHEN t.date >= ? AND t.date < ? THEN t.amount_cents ELSE 0 END), 0) AS prev_3mo_cents
         FROM transactions t
         JOIN categories c ON c.id = t.category_id
         WHERE t.user_id = ?
           AND t.date >= ?
           AND t.amount_cents > 0
           AND c.is_income = 0
         GROUP BY c.name
         HAVING current_cents >= ? AND prev_3mo_cents >= ?`,
      )
      .bind(monthStart, threeMonthsAgo, monthStart, userId, threeMonthsAgo, MIN_CURRENT_CENTS, MIN_AVERAGE_CENTS * 3)
      .all<CategoryRow>();

    const triggered: { category: string; pct: number; narration: string }[] = [];

    for (const row of results ?? []) {
      const averageMonthly = row.prev_3mo_cents / 3;
      const pct = Math.round(((row.current_cents - averageMonthly) / averageMonthly) * 100);
      if (pct < THRESHOLD_PERCENT) continue;

      const body = await narrateAnomaly(
        {
          category: row.category,
          percentAbove: pct,
          currentSpend: row.current_cents,
          averageSpend: averageMonthly,
        },
        env,
      );

      await notify({
        userId,
        type: "spending_anomaly",
        title: `${row.category} spending is up this month`,
        body,
        actionUrl: "/app/transactions",
        metadata: { category: row.category, percentAbove: pct, currentCents: row.current_cents },
      });

      triggered.push({ category: row.category, pct, narration: body });
    }

    // One summary email per detection run — only when something actually
    // fired. The in-app notification above is the primary channel; email
    // is for users who don't open the app daily.
    if (triggered.length > 0) {
      try {
        const admin = createAdminClient();
        const { data } = await admin.auth.admin.getUserById(userId);
        const email = data.user?.email;
        if (email) {
          const top = triggered[0]!;
          const detail = triggered.length === 1
            ? `${top.narration} (up ${top.pct}% from your 3-month average)`
            : `${top.category} is up ${top.pct}% and ${triggered.length - 1} other categor${triggered.length - 1 === 1 ? "y is" : "ies are"} also trending high.`;
          await sendUnusualActivityEmail({
            email,
            category: triggered.length === 1 ? top.category : "Spending up across categories",
            detail,
          });
        }
      } catch (err) {
        console.error("[anomaly-spending] email send failed:", err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    console.error("[anomaly-spending] detection failed:", err instanceof Error ? err.message : err);
  }
}
