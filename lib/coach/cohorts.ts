/**
 * Coach cohort computation — derives who-should-hear-this lists from
 * existing data (no new schema). Used by /coach/outreach to fire
 * targeted, AI-personalized blasts.
 *
 *   • Every cohort scopes by the coach's active connections first, so a
 *     coach can only ever target their own clients.
 *   • Caps at 100 clients per cohort — Pro-tier with bigger books need
 *     to segment more narrowly. The send action additionally caps
 *     dispatch to BULK_SEND_MAX_RECIPIENTS = 30.
 *   • Returns enough per-client context (signal value) for the AI
 *     personalization step to do its job without re-fetching.
 */

import { getEnvAsync } from "@/lib/cf-context";

export type CohortKey =
  | "inactive_14d"
  | "inactive_30d"
  | "needs_reauth"
  | "no_budget_this_month"
  | "goal_at_risk";

export const COHORT_LABELS: Record<CohortKey, { label: string; description: string }> = {
  inactive_14d: {
    label:       "Inactive 14+ days",
    description: "Clients who haven't opened the app or checked notifications in 14+ days.",
  },
  inactive_30d: {
    label:       "Inactive 30+ days",
    description: "Quiet for over a month — heavier check-in usually warranted.",
  },
  needs_reauth: {
    label:       "Bank needs re-auth",
    description: "Plaid connection broken — transactions are stale until they reconnect.",
  },
  no_budget_this_month: {
    label:       "No budget this month",
    description: "Connected but hasn't set a budget for the current month.",
  },
  goal_at_risk: {
    label:       "Goal at risk",
    description: "Has an active savings goal under 50% progress with a target date in the next 90 days.",
  },
};

export const MAX_COHORT_SIZE = 100;

export interface CohortMember {
  clientId:    string;
  fullName:    string | null;
  /** Free-form signal text used to personalize the AI email. */
  signal:      string;
}

interface ConnectionRow { customer_id: string; full_name: string | null }

async function listCoachClientIds(coachId: string): Promise<ConnectionRow[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT cc.customer_id, p.full_name
       FROM coach_connections cc
       LEFT JOIN profiles p ON p.id = cc.customer_id
       WHERE cc.coach_id = ? AND cc.status = 'active'
       LIMIT ?`,
    )
    .bind(coachId, MAX_COHORT_SIZE)
    .all<ConnectionRow>();
  return results ?? [];
}

export async function computeCohort(coachId: string, cohort: CohortKey): Promise<CohortMember[]> {
  const clients = await listCoachClientIds(coachId);
  if (clients.length === 0) return [];
  const env = await getEnvAsync();
  const ids = clients.map((c) => c.customer_id);
  const placeholders = ids.map(() => "?").join(",");
  const nameById = new Map(clients.map((c) => [c.customer_id, c.full_name]));

  switch (cohort) {
    case "inactive_14d":
    case "inactive_30d": {
      const days = cohort === "inactive_14d" ? 14 : 30;
      const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT id, last_active_at FROM profiles
           WHERE id IN (${placeholders})
             AND (last_active_at IS NULL OR last_active_at < ?)`,
        )
        .bind(...ids, cutoff)
        .all<{ id: string; last_active_at: string | null }>();
      return (results ?? []).map((r) => {
        const inactiveDays = r.last_active_at
          ? Math.floor((Date.now() - new Date(r.last_active_at).getTime()) / 86_400_000)
          : null;
        return {
          clientId: r.id,
          fullName: nameById.get(r.id) ?? null,
          signal:   inactiveDays === null
            ? "Has never opened the app since connecting"
            : `Hasn't opened the app in ${inactiveDays} days`,
        };
      });
    }

    case "needs_reauth": {
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT DISTINCT user_id FROM plaid_items
           WHERE user_id IN (${placeholders}) AND status = 'needs_reauth'`,
        )
        .bind(...ids)
        .all<{ user_id: string }>();
      return (results ?? []).map((r) => ({
        clientId: r.user_id,
        fullName: nameById.get(r.user_id) ?? null,
        signal:   "Bank connection requires re-authentication — transactions are stale",
      }));
    }

    case "no_budget_this_month": {
      const now = new Date();
      const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
      // "Has a budget" = a legacy per-category `budgets` row this month OR a
      // completed budget_setup (any method). Method users (PYF/zero-based/
      // envelope/etc.) never write `budgets` rows — their standing method
      // setup IS their budget — so keying only off `budgets` mis-flagged every
      // method client into this outreach cohort.
      const [budgetRows, setupRows] = await Promise.all([
        env.DB_CORE
          .prepare(
            `SELECT DISTINCT user_id FROM budgets
             WHERE user_id IN (${placeholders}) AND month = ?`,
          )
          .bind(...ids, monthStart)
          .all<{ user_id: string }>(),
        env.DB_CORE
          .prepare(
            `SELECT user_id FROM budget_setup
             WHERE user_id IN (${placeholders})
               AND completed_at IS NOT NULL AND archived_at IS NULL AND cancelled_at IS NULL`,
          )
          .bind(...ids)
          .all<{ user_id: string }>(),
      ]);
      const withBudget = new Set([
        ...(budgetRows.results ?? []).map((r) => r.user_id),
        ...(setupRows.results ?? []).map((r) => r.user_id),
      ]);
      return ids
        .filter((id) => !withBudget.has(id))
        .map((id) => ({
          clientId: id,
          fullName: nameById.get(id) ?? null,
          signal:   `Hasn't set a budget for ${now.toLocaleDateString("en-US", { month: "long", year: "numeric" })}`,
        }));
    }

    case "goal_at_risk": {
      const horizon = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
      const today   = new Date().toISOString().slice(0, 10);
      const { results } = await env.DB_CORE
        .prepare(
          // For account-linked goals the live progress is the account balance
          // minus the starting balance — not the cached current_amount_cents
          // (which Plaid sync doesn't touch). Resolve it inline so the
          // at-risk filter matches what the client sees on /app/goals.
          `SELECT g.user_id, g.name AS goal_name,
                  CASE WHEN g.account_id IS NOT NULL AND a.current_balance_cents IS NOT NULL
                       THEN max(0, a.current_balance_cents - COALESCE(g.starting_balance_cents, 0))
                       ELSE g.current_amount_cents END AS current_amount_cents,
                  g.target_amount_cents, g.target_date
           FROM goals g
           LEFT JOIN accounts a ON a.id = g.account_id
           WHERE g.user_id IN (${placeholders})
             AND g.status = 'active' AND g.archived_at IS NULL
             AND g.target_date IS NOT NULL
             AND g.target_date BETWEEN ? AND ?
             AND g.target_amount_cents > 0
             AND ((CASE WHEN g.account_id IS NOT NULL AND a.current_balance_cents IS NOT NULL
                        THEN max(0, a.current_balance_cents - COALESCE(g.starting_balance_cents, 0))
                        ELSE g.current_amount_cents END) * 100 / g.target_amount_cents) < 50`,
        )
        .bind(...ids, today, horizon)
        .all<{ user_id: string; goal_name: string; current_amount_cents: number; target_amount_cents: number; target_date: string }>();
      // Dedup by user — one signal line per client even if multiple goals match.
      const seen = new Set<string>();
      const out: CohortMember[] = [];
      for (const g of results ?? []) {
        if (seen.has(g.user_id)) continue;
        seen.add(g.user_id);
        const pct = Math.floor((g.current_amount_cents / g.target_amount_cents) * 100);
        out.push({
          clientId: g.user_id,
          fullName: nameById.get(g.user_id) ?? null,
          signal:   `"${g.goal_name}" is at ${pct}% with target date ${g.target_date}`,
        });
      }
      return out;
    }
  }
}
