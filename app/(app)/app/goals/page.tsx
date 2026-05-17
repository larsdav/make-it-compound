import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { decryptAccountMask } from "@/lib/encryption";
import GoalsDebtsManager from "./GoalsDebtsManager";

export const metadata: Metadata = {
  title: "Goals & Debts",
  robots: { index: false, follow: false },
};

export default async function GoalsPage() {
  const supabase = await createClient();

  const [{ data: goals }, { data: debts }, { data: accounts }] = await Promise.all([
    supabase
      .from("goals")
      .select("id, name, type, target_amount_cents, current_amount_cents, target_date, status, accounts(name)")
      .eq("status", "active")
      .order("created_at"),
    supabase
      .from("debts")
      .select("id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents, payoff_strategy")
      .order("apr_basis_points", { ascending: false }),
    supabase
      .from("accounts")
      .select("id, name, mask")
      .order("name"),
  ]);

  const decryptedAccounts = (accounts ?? []).map(a => ({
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
        goals={(goals ?? []) as unknown as { id: string; name: string; type: string; target_amount_cents: number; current_amount_cents: number; target_date: string | null; status: string; accounts: { name: string } | null }[]}
        debts={debts ?? []}
        accounts={decryptedAccounts}
      />
    </div>
  );
}
