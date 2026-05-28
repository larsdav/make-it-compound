import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import GoalsDebtsManager from "./GoalsDebtsManager";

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
    starting_balance_cents: number | null;
    account_balance_cents: number | null;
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
    account_id: string | null;
  };
  type AccountRow = { id: string; name: string; mask: string | null; current_balance_cents: number | null };

  // Account/Plaid scope stays user_id-based (accounts are per-user owned).
  // Budgets/goals/debts/contributions use the new shared scope.
  const scope    = await getHouseholdReadScope(user.id, env);
  const aSc      = householdScopeSql(scope, "user_id");
  const piSc     = householdScopeSql(scope, "user_id");
  const { householdId } = await getHouseholdKey(user.id, env);
  const goalScope = sharedResourceWhere(householdId, user.id);
  const debtScope = sharedResourceWhere(householdId, user.id);

  const [goalsRes, debtsRes, accountsRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT g.id, g.user_id, g.name, g.type, g.emoji, g.color, g.is_family_visible,
                g.target_amount_cents, g.current_amount_cents,
                g.target_date, g.status, g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE ${goalScope.sql.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")}
           AND g.status = 'active' AND g.archived_at IS NULL
         ORDER BY g.created_at`,
      )
      .bind(...goalScope.binds)
      .all<GoalRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, name, type, balance_cents, original_balance_cents,
                apr_basis_points, min_payment_cents, payoff_strategy, account_id
         FROM debts WHERE ${debtScope.sql}
         ORDER BY apr_basis_points DESC`,
      )
      .bind(...debtScope.binds)
      .all<DebtRow>(),
    env.DB_CORE
      .prepare(
        // Only offer live accounts in the "link to account" dropdown —
        // a disconnected bank shouldn't be a valid goal target.
        `SELECT id, name, mask, current_balance_cents FROM accounts
         WHERE ${aSc.whereClause}
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE ${piSc.whereClause} AND status = 'disconnected'
                ))
         ORDER BY name`,
      )
      .bind(...aSc.binds, ...piSc.binds)
      .all<AccountRow>(),
  ]);

  const debts       = debtsRes.results ?? [];
  const accountList = accountsRes.results ?? [];

  // Hydrate account name onto each goal so the manager can render the
  // linked-account label without a second lookup.
  const accountById = new Map(accountList.map((a) => [a.id, a.name]));
  const goals = (goalsRes.results ?? []).map((g) => ({
    ...g,
    accounts: g.account_id ? { name: accountById.get(g.account_id) ?? "" } : null,
  }));

  const decryptedAccounts = accountList.map((a) => ({
    ...a,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-10">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Savings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Goals</h1>
      </div>

      <GoalsDebtsManager
        goals={goals}
        debts={debts}
        accounts={decryptedAccounts}
      />
    </div>
  );
}
