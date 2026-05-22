import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { projectGoal } from "@/lib/goals";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import GoalsDebtsManager from "./GoalsDebtsManager";
import VisualGoals from "./VisualGoals";

export const metadata: Metadata = {
  title: "Goals & Debts",
  robots: { index: false, follow: false },
};

export default async function GoalsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();

  type GoalRow = {
    id: string;
    user_id: string;
    name: string;
    type: string;
    emoji: string | null;
    color: string;
    is_family_visible: number;
    target_amount_cents: number;
    current_amount_cents: number;
    target_date: string | null;
    status: string;
    account_id: string | null;
  };
  type DebtRow = {
    id: string;
    user_id: string;
    name: string;
    type: string;
    balance_cents: number;
    original_balance_cents: number;
    apr_basis_points: number;
    min_payment_cents: number;
    payoff_strategy: string;
  };
  type AccountRow = { id: string; name: string; mask: string | null };

  // Date math is intentionally per-request — the cutoff for "recent
  // contributions" shifts daily. Server-component render purity rule
  // doesn't apply to time-of-request reads.
  // eslint-disable-next-line react-hooks/purity
  const sixtyDaysAgoIso = new Date(Date.now() - 60 * 86_400_000).toISOString();

  // Account/Plaid scope stays user_id-based (accounts are per-user owned).
  // Budgets/goals/debts/contributions use the new shared scope.
  const scope    = await getHouseholdReadScope(user.id, env);
  const aSc      = householdScopeSql(scope, "user_id");
  const piSc     = householdScopeSql(scope, "user_id");
  const { householdId } = await getHouseholdKey(user.id, env);
  const goalScope = sharedResourceWhere(householdId, user.id);
  const debtScope = sharedResourceWhere(householdId, user.id);
  const contribScope = sharedResourceWhere(householdId, user.id);

  const [goalsRes, debtsRes, accountsRes, paceRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, name, type, emoji, color, is_family_visible,
                target_amount_cents, current_amount_cents,
                target_date, status, account_id
         FROM goals WHERE ${goalScope.sql} AND status = 'active' AND archived_at IS NULL
         ORDER BY created_at`,
      )
      .bind(...goalScope.binds)
      .all<GoalRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, name, type, balance_cents, original_balance_cents,
                apr_basis_points, min_payment_cents, payoff_strategy
         FROM debts WHERE ${debtScope.sql}
         ORDER BY apr_basis_points DESC`,
      )
      .bind(...debtScope.binds)
      .all<DebtRow>(),
    env.DB_CORE
      .prepare(
        // Only offer live accounts in the "link to account" dropdown —
        // a disconnected bank shouldn't be a valid goal target.
        `SELECT id, name, mask FROM accounts
         WHERE ${aSc.whereClause}
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE ${piSc.whereClause} AND status = 'disconnected'
                ))
         ORDER BY name`,
      )
      .bind(...aSc.binds, ...piSc.binds)
      .all<AccountRow>(),
    env.DB_CORE
      .prepare(
        `SELECT goal_id, SUM(amount_cents) AS recent
         FROM savings_goal_contributions
         WHERE ${contribScope.sql} AND contributed_at >= ?
         GROUP BY goal_id`,
      )
      .bind(...contribScope.binds, sixtyDaysAgoIso)
      .all<{ goal_id: string; recent: number }>(),
  ]);

  const debts       = debtsRes.results ?? [];
  const accountList = accountsRes.results ?? [];
  const paceByGoal  = new Map((paceRes.results ?? []).map((r) => [r.goal_id, Math.round(r.recent / 2)]));

  // Hydrate account name onto each goal for the legacy GoalsDebtsManager.
  const accountById = new Map(accountList.map((a) => [a.id, a.name]));
  const goals = (goalsRes.results ?? []).map((g) => ({
    ...g,
    accounts: g.account_id ? { name: accountById.get(g.account_id) ?? "" } : null,
  }));

  const decryptedAccounts = accountList.map((a) => ({
    ...a,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));

  // Visual goals payload — matches /api/goals shape so the client component
  // can re-fetch via that endpoint after mutations.
  const visualGoals = (goalsRes.results ?? []).map((g) => ({
    id:              g.id,
    userId:          g.user_id,
    title:           g.name,
    type:            g.type,
    emoji:           g.emoji,
    color:           g.color,
    targetAmount:    g.target_amount_cents,
    currentAmount:   g.current_amount_cents,
    targetDate:      g.target_date,
    isFamilyVisible: g.is_family_visible === 1,
    status:          g.status,
    percentComplete: g.target_amount_cents > 0
      ? Math.min(Math.round((g.current_amount_cents / g.target_amount_cents) * 100), 100)
      : 0,
    projection: projectGoal({
      targetCents:        g.target_amount_cents,
      currentCents:       g.current_amount_cents,
      targetDate:         g.target_date,
      recentMonthlyCents: paceByGoal.get(g.id) ?? 0,
    }),
  }));

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-10">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Savings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Goals</h1>
      </div>

      {/* Family-friendly visual goals — the main surface. */}
      <VisualGoals initialGoals={visualGoals} />

      {/* Debts section — under the legacy manager for now. */}
      {debts.length > 0 && (
        <div className="border-t border-stone-200 dark:border-gray-800 pt-8">
          <h2 className="text-lg font-bold text-brand-black dark:text-white mb-4">Debts</h2>
          <GoalsDebtsManager
            goals={goals}
            debts={debts}
            accounts={decryptedAccounts}
          />
        </div>
      )}
    </div>
  );
}
