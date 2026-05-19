import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import GoalsDebtsManager from "./GoalsDebtsManager";

export const metadata: Metadata = {
  title: "Goals & Debts",
  robots: { index: false, follow: false },
};

export default async function GoalsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();

  type GoalRow = {
    id: string;
    name: string;
    type: string;
    target_amount_cents: number;
    current_amount_cents: number;
    target_date: string | null;
    status: string;
    account_id: string | null;
  };
  type DebtRow = {
    id: string;
    name: string;
    type: string;
    balance_cents: number;
    original_balance_cents: number;
    apr_basis_points: number;
    min_payment_cents: number;
    payoff_strategy: string;
  };
  type AccountRow = { id: string; name: string; mask: string | null };

  const [goalsRes, debtsRes, accountsRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, name, type, target_amount_cents, current_amount_cents,
                target_date, status, account_id
         FROM goals WHERE user_id = ? AND status = 'active'
         ORDER BY created_at`,
      )
      .bind(user.id)
      .all<GoalRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, name, type, balance_cents, original_balance_cents,
                apr_basis_points, min_payment_cents, payoff_strategy
         FROM debts WHERE user_id = ?
         ORDER BY apr_basis_points DESC`,
      )
      .bind(user.id)
      .all<DebtRow>(),
    env.DB_CORE
      .prepare("SELECT id, name, mask FROM accounts WHERE user_id = ? ORDER BY name")
      .bind(user.id)
      .all<AccountRow>(),
  ]);

  const debts = debtsRes.results ?? [];
  const accountList = accountsRes.results ?? [];

  // Hydrate account name onto each goal (the old query used a SQL join).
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
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-6">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Goals & Debts</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Goals & Debts</h1>
      </div>

      <GoalsDebtsManager
        goals={goals}
        debts={debts}
        accounts={decryptedAccounts}
      />
    </div>
  );
}
