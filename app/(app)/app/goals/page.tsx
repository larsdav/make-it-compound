import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { loadLinksForScope } from "@/lib/transaction-links";
import { getRecurringBillsForUser } from "@/lib/recurring";
import GoalsDebtsManager from "./GoalsDebtsManager";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import MethodGoalCard from "@/components/goals/MethodGoalCard";
import { getMethodPageContext } from "@/lib/budget-methods/page-context";

export const metadata: Metadata = {
  title: "Goals & Debts",
  robots: { index: false, follow: false },
};

export default async function GoalsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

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
    treatment: string | null;
    account_id: string | null;
    account_balance_cents: number | null;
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

  const [goalsRes, debtsRes, accountsRes, links, recurringBills] = await Promise.all([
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
        `SELECT d.id, d.user_id, d.name, d.type, d.balance_cents, d.original_balance_cents,
                d.apr_basis_points, d.min_payment_cents, d.payoff_strategy, d.treatment, d.account_id,
                a.current_balance_cents AS account_balance_cents
         FROM debts d
         LEFT JOIN accounts a ON a.id = d.account_id
         WHERE ${debtScope.sql.replace(/\buser_id\b/g, "d.user_id").replace(/\bhousehold_id\b/g, "d.household_id")}
         ORDER BY d.apr_basis_points DESC`,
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
    loadLinksForScope(env.DB_CORE, user.id, householdId),
    getRecurringBillsForUser(user.id, env),
  ]);

  // Merchant options for the auto-link picker — de-duped recurring bill names
  // with their typical charge (used to pre-fill the "fixed amount" hint).
  const recurringMerchants = Array.from(
    new Map(recurringBills.map((b) => [b.merchant, b.typicalCents])).entries(),
  ).map(([merchant, typicalCents]) => ({ merchant, typicalCents }));

  const accountList = accountsRes.results ?? [];

  // Hydrate account name onto each goal/debt so the manager can render the
  // linked-account label without a second lookup.
  const accountById = new Map(accountList.map((a) => [a.id, a.name]));
  const goals = (goalsRes.results ?? []).map((g) => ({
    ...g,
    accounts: g.account_id ? { name: accountById.get(g.account_id) ?? "" } : null,
  }));
  const debts = (debtsRes.results ?? []).map((d) => ({
    ...d,
    accounts: d.account_id ? { name: accountById.get(d.account_id) ?? "" } : null,
  }));

  const decryptedAccounts = accountList.map((a) => ({
    ...a,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));

  // Method tie-in (best-effort): PYF's savings target is the built-in first
  // goal; plan-ahead's sinking funds already cover irregular-expense saving.
  const methodCtx = await getMethodPageContext(env, user.id).catch(() => null);

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader eyebrow="Planning" title="Goals & Debts" />

      {methodCtx && <MethodGoalCard ctx={methodCtx} />}

      <GoalsDebtsManager
        goals={goals}
        debts={debts}
        accounts={decryptedAccounts}
        links={links}
        recurringMerchants={recurringMerchants}
      />
    </PageShell>
  );
}
