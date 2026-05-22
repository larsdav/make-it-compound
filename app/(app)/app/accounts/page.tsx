import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import AccountsManager from "./AccountsManager";

export const metadata: Metadata = {
  title: "Accounts",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

interface AccountRow {
  id: string;
  user_id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string;
  institution_name: string | null;
  current_balance_cents: number;
  available_balance_cents: number | null;
  is_manual: number;
  plaid_item_id: string | null;
}

interface PlaidItemRow {
  id: string;
  user_id: string;
  institution_name: string | null;
  status: string;
  last_synced_at: string | null;
}

export default async function AccountsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  // Household-aware read scope: when the caller is a member, fetch the
  // union of every household member's accounts so a member who hasn't
  // connected their own bank still sees the household's accounts. The
  // mutation paths (delete account, edit mask, etc.) live in
  // AccountsManager and keep their own per-user gating so a member
  // can't change the owner's records.
  const scope = await getHouseholdReadScope(user.id, env);
  const accountsScope    = householdScopeSql(scope, "user_id");
  const plaidItemsScope  = householdScopeSql(scope, "user_id");
  const [{ results: accounts }, { results: plaidItems }] = await Promise.all([
    env.DB_CORE
      .prepare(
        // Hide accounts whose Plaid Item is disconnected — when the user
        // removes a bank we keep the rows for historical transactions but
        // they shouldn't surface on the live accounts page (or net-worth
        // math). Manual accounts (plaid_item_id IS NULL) are always shown.
        `SELECT id, user_id, name, mask, type, subtype, institution_name,
                current_balance_cents, available_balance_cents, is_manual,
                plaid_item_id
         FROM accounts
         WHERE ${accountsScope.whereClause}
           AND (
             plaid_item_id IS NULL
             OR plaid_item_id NOT IN (
               SELECT id FROM plaid_items
               WHERE ${plaidItemsScope.whereClause} AND status = 'disconnected'
             )
           )
         ORDER BY institution_name, type, name`,
      )
      .bind(...accountsScope.binds, ...plaidItemsScope.binds)
      .all<AccountRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, institution_name, status, last_synced_at
         FROM plaid_items WHERE ${plaidItemsScope.whereClause} AND status != 'disconnected'
         ORDER BY created_at DESC`,
      )
      .bind(...plaidItemsScope.binds)
      .all<PlaidItemRow>(),
  ]);

  // Build a name lookup for the household so we can label shared rows
  // with the owning user's display name. The current user is omitted
  // (their own rows don't need a label). A missing entry falls back to
  // "Family member" in the UI.
  const memberNames: Record<string, string> = {};
  if (scope.isShared) {
    const otherIds = scope.userIds.filter((id) => id !== user.id);
    if (otherIds.length > 0) {
      const placeholders = otherIds.map(() => "?").join(",");
      const { results: profiles } = await env.DB_CORE
        .prepare(`SELECT id, full_name FROM profiles WHERE id IN (${placeholders})`)
        .bind(...otherIds)
        .all<{ id: string; full_name: string | null }>();
      for (const p of profiles ?? []) {
        if (p.full_name) memberNames[p.id] = p.full_name;
      }
    }
  }

  const list = accounts.map((a) => ({
    ...a,
    is_manual: a.is_manual === 1,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));
  const totalAssets = list.filter(a => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = list.filter(a => a.type === "credit" || a.type === "loan").reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth    = totalAssets - totalDebt;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Accounts</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Your accounts</h1>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[
          { label: "Net Worth",    value: netWorth,    color: "text-brand-green" },
          { label: "Total Assets", value: totalAssets, color: "text-brand-black dark:text-white" },
          { label: "Total Debt",   value: totalDebt,   color: "text-rose-600"   },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-3 py-3 sm:px-5 sm:py-4">
            <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 mb-0.5 sm:mb-1">{label}</p>
            <p className={`text-base sm:text-xl font-bold truncate ${color}`}>{fmt(value)}</p>
          </div>
        ))}
      </div>

      <AccountsManager
        accounts={list}
        plaidItems={plaidItems ?? []}
        currentUserId={user.id}
        memberNames={memberNames}
      />
    </div>
  );
}
