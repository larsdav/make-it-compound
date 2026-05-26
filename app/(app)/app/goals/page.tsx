import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { projectGoal, resolveGoalCurrentCents } from "@/lib/goals";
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

  // Recent confirmed transfers into goal-linked accounts. Surfaces "+$500 on
  // May 24" rows under each account-linked goal card so the user sees the
  // auto-tracking working without inspecting the underlying account.
  const accountIdsWithGoals = Array.from(new Set(
    (goalsRes.results ?? [])
      .map((g) => g.account_id)
      .filter((x): x is string => !!x),
  ));
  type TransferRow = { account_id: string; date: string; amount_cents: number; name: string };
  let transfersByAccount = new Map<string, TransferRow[]>();
  if (accountIdsWithGoals.length > 0) {
    const aPh = accountIdsWithGoals.map(() => "?").join(",");
    const sixtyDaysAgo = sixtyDaysAgoIso.slice(0, 10);
    const { results: transferRows } = await env.DB_LEDGER
      .prepare(
        `SELECT t.account_id, t.date, t.amount_cents, COALESCE(t.merchant_name, t.name) AS name
         FROM transfer_pairs p
         JOIN transactions t ON t.id = p.inflow_txn_id
         WHERE p.user_id = ?
           AND p.status = 'confirmed'
           AND t.account_id IN (${aPh})
           AND t.date >= ?
         ORDER BY t.date DESC
         LIMIT 50`,
      )
      .bind(user.id, ...accountIdsWithGoals, sixtyDaysAgo)
      .all<TransferRow>();
    transfersByAccount = (transferRows ?? []).reduce((m, r) => {
      const list = m.get(r.account_id) ?? [];
      if (list.length < 5) list.push(r);
      m.set(r.account_id, list);
      return m;
    }, new Map<string, TransferRow[]>());
  }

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
  // can re-fetch via that endpoint after mutations. For account-linked goals,
  // currentAmount is the balance delta since goal creation (so transfers into
  // the linked account auto-track without manual contributions).
  const visualGoals = (goalsRes.results ?? []).map((g) => {
    const currentAmount = resolveGoalCurrentCents({
      accountId:            g.account_id,
      startingBalanceCents: g.starting_balance_cents,
      accountBalanceCents:  g.account_balance_cents,
      currentAmountCents:   g.current_amount_cents,
    });
    const recentTransfers = g.account_id
      ? (transfersByAccount.get(g.account_id) ?? []).map((t) => ({
          date:        t.date,
          amountCents: Math.abs(t.amount_cents),
          name:        t.name,
        }))
      : [];
    return {
      id:              g.id,
      userId:          g.user_id,
      title:           g.name,
      type:            g.type,
      emoji:           g.emoji,
      color:           g.color,
      targetAmount:    g.target_amount_cents,
      currentAmount,
      targetDate:      g.target_date,
      isFamilyVisible: g.is_family_visible === 1,
      status:          g.status,
      accountId:       g.account_id,
      accountName:     g.account_id ? (accountById.get(g.account_id) ?? null) : null,
      recentTransfers,
      percentComplete: g.target_amount_cents > 0
        ? Math.min(Math.round((currentAmount / g.target_amount_cents) * 100), 100)
        : 0,
      projection: projectGoal({
        targetCents:        g.target_amount_cents,
        currentCents:       currentAmount,
        targetDate:         g.target_date,
        recentMonthlyCents: paceByGoal.get(g.id) ?? 0,
      }),
    };
  });

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-10">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Savings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Goals</h1>
      </div>

      {/* Family-friendly visual goals — the main surface. */}
      <VisualGoals initialGoals={visualGoals} accounts={decryptedAccounts} />

      {/* Legacy goals + debts manager — VisualGoals above is the family
          surface; the manager below keeps the detailed goals view and is
          the only entry point for adding/editing debts. Always mounted so
          users with no debts still see the "+ Add debt" button. */}
      <div className="border-t border-stone-200 dark:border-gray-800 pt-8">
        <GoalsDebtsManager
          goals={goals}
          debts={debts}
          accounts={decryptedAccounts}
        />
      </div>
    </div>
  );
}
