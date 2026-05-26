import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import AccountsManager from "./AccountsManager";
import { fmtCentsShort } from "@/lib/format";

export const metadata: Metadata = {
  title: "Accounts",
  robots: { index: false, follow: false },
};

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

  // ── 30-day per-account balance series for sparklines ──
  // Reconstruct daily ending balance from current balance + cumulative
  // forward-walked txns. amount_cents > 0 = spend (reduces balance);
  // amount_cents < 0 = income (raises balance). So balance at end of
  // day D = current_balance + Σ(amount_cents where date > D).
  //
  // Date.now() is intentional here — server components on Cloudflare
  // workers are not cached; each invocation IS a fresh render and time
  // is part of the request input. The react-hooks/purity rule exists
  // to prevent client-side render-loop flicker; it doesn't apply on
  // the server. Capture once at the top to keep the rest pure.
  // eslint-disable-next-line react-hooks/purity -- server component, see above
  const nowMs = Date.now();
  // eslint-disable-next-line react-hooks/purity -- server component, see above
  const thirtyDaysAgoIso = new Date(nowMs - 29 * 86400000).toISOString().split("T")[0]!;
  // eslint-disable-next-line react-hooks/purity -- server component, see above
  const todayIso = new Date(nowMs).toISOString().split("T")[0]!;
  const txnScope = householdScopeSql(scope, "user_id");
  const { results: txnRows } = await env.DB_LEDGER
    .prepare(
      `SELECT account_id, date, SUM(amount_cents) AS amt
       FROM transactions
       WHERE ${txnScope.whereClause} AND date >= ? AND date <= ?
       GROUP BY account_id, date`,
    )
    .bind(...txnScope.binds, thirtyDaysAgoIso, todayIso)
    .all<{ account_id: string; date: string; amt: number }>();

  // dateSeries: ordered list of YYYY-MM-DD across the 30-day window.
  const dateSeries: string[] = [];
  for (let i = 29; i >= 0; i--) {
    dateSeries.push(new Date(nowMs - i * 86400000).toISOString().split("T")[0]!);
  }
  const txnsByAccount: Map<string, Map<string, number>> = new Map();
  for (const r of txnRows ?? []) {
    let m = txnsByAccount.get(r.account_id);
    if (!m) { m = new Map(); txnsByAccount.set(r.account_id, m); }
    m.set(r.date, r.amt);
  }
  function balanceSeries(accountId: string, currentBalance: number): number[] {
    const byDate = txnsByAccount.get(accountId) ?? new Map<string, number>();
    // Walk backwards from today's balance, adding back each day's net txn
    // amount to recover the prior day's ending balance.
    const series = new Array<number>(dateSeries.length);
    let bal = currentBalance;
    for (let i = dateSeries.length - 1; i >= 0; i--) {
      series[i] = bal;
      const todaysNet = byDate.get(dateSeries[i]!) ?? 0;
      bal = bal + todaysNet;
    }
    return series;
  }

  // Last-synced lookup per Plaid item, used to stamp account rows.
  const plaidItemMap = new Map<string, { last_synced_at: string | null; status: string }>();
  for (const it of plaidItems ?? []) {
    plaidItemMap.set(it.id, { last_synced_at: it.last_synced_at, status: it.status });
  }

  const list = accounts.map((a) => ({
    ...a,
    is_manual: a.is_manual === 1,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
    sparkline: balanceSeries(a.id, a.current_balance_cents),
    last_synced_at: a.plaid_item_id ? plaidItemMap.get(a.plaid_item_id)?.last_synced_at ?? null : null,
  }));
  const totalAssets = list.filter(a => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = list.filter(a => a.type === "credit" || a.type === "loan").reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const netWorth    = totalAssets - totalDebt;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Accounts</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Your Accounts</h1>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {[
          { label: "Net Worth",    value: netWorth,    color: "text-brand-green" },
          { label: "Total Assets", value: totalAssets, color: "text-brand-black dark:text-white" },
          { label: "Total Debt",   value: totalDebt,   color: "text-rose-600"   },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none px-3 py-3 sm:px-5 sm:py-4 min-w-0">
            <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 mb-0.5 sm:mb-1">{label}</p>
            <p className={`text-sm sm:text-xl font-bold truncate tabular-nums ${color}`}>{fmtCentsShort(value)}<span className="hidden sm:inline">{/* full value visible on sm+ via title */}</span></p>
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
