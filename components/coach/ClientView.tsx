import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";

/**
 * Read-only client view shared by:
 *   • /coach/[customerId]            — used by coaches with an active connection
 *   • /admin/clients/[customerId]    — used by the platform admin (bypass)
 *
 * Same data, same layout. Caller has already done the access check + access
 * logging; we just render.
 */
export interface ClientViewProps {
  customerId:    string;
  /** "/coach" or "/admin/clients" — controls the "back" link. */
  backHref:      string;
  backLabel:     string;
  /** Banner shown when the viewer is admin without an explicit connection. */
  isAdminBypass: boolean;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

interface AccountRow {
  id: string;
  name: string;
  type: string;
  subtype: string;
  current_balance_cents: number;
}
interface TxRow {
  id: string;
  date: string;
  name: string;
  merchant_name: string | null;
  amount_cents: number;
  category_id: string | null;
}
interface CategoryRow { id: string; name: string }

export default async function ClientView({ customerId, backHref, backLabel, isAdminBypass }: ClientViewProps) {
  const env = await getEnvAsync();
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

  const [profile, accountsRes, txRes, budgetsRes] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name, created_at FROM profiles WHERE id = ? LIMIT 1")
      .bind(customerId)
      .first<{ full_name: string | null; created_at: string }>(),
    env.DB_CORE
      .prepare(
        // Coach view mirrors what the client sees on their accounts page —
        // disconnected banks are hidden so net-worth totals match.
        `SELECT id, name, type, subtype, current_balance_cents
         FROM accounts
         WHERE user_id = ?
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE user_id = ? AND status = 'disconnected'
                ))`,
      )
      .bind(customerId, customerId)
      .all<AccountRow>(),
    env.DB_LEDGER
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents, category_id
         FROM transactions
         WHERE user_id = ?
         ORDER BY date DESC, id DESC
         LIMIT 20`,
      )
      .bind(customerId)
      .all<TxRow>(),
    env.DB_CORE
      .prepare("SELECT amount_cents FROM budgets WHERE user_id = ? AND month = ?")
      .bind(customerId, monthStart)
      .all<{ amount_cents: number }>(),
  ]);

  const accounts = accountsRes.results ?? [];
  const recentTx = txRes.results ?? [];
  const budgetTotals = budgetsRes.results ?? [];

  // Cross-DB enrichment: pull category names in one round-trip from compound-core.
  const categoryIds = Array.from(
    new Set(recentTx.map((t) => t.category_id).filter((id): id is string => !!id)),
  );
  const catMap = new Map<string, string>();
  if (categoryIds.length > 0) {
    const placeholders = categoryIds.map(() => "?").join(",");
    const catRes = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${placeholders})`)
      .bind(...categoryIds)
      .all<CategoryRow>();
    for (const c of catRes.results ?? []) catMap.set(c.id, c.name);
  }

  const totalAssets = accounts
    .filter((a) => a.type === "depository" || a.type === "investment")
    .reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt = accounts
    .filter((a) => a.type === "credit" || a.type === "loan")
    .reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const totalBudgeted = budgetTotals.reduce((s, b) => s + b.amount_cents, 0);

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10">
      <Link href={backHref} className="text-sm text-brand-green hover:underline">← {backLabel}</Link>

      {isAdminBypass && (
        <div className="mt-4 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 text-xs text-amber-800 inline-block">
          Admin access — viewing without a coach connection. This is logged with an ADMIN_ prefix in the client&apos;s transparency log.
        </div>
      )}

      <header className="mt-6 mb-10">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Read-only client view</p>
        <h1 className="text-3xl font-bold text-brand-black dark:text-white">
          {profile?.full_name ?? "(no name set)"}
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Client since {profile?.created_at ? new Date(profile.created_at).toLocaleDateString("en-US", { timeZone: "UTC" }) : "—"}
        </p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-10">
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Assets</p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalAssets)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Debt</p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalDebt)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
            Budget · {now.toLocaleDateString("en-US", { month: "long" })}
          </p>
          <p className="text-2xl font-bold text-brand-black dark:text-white">{fmt(totalBudgeted)}</p>
        </div>
      </div>

      <section className="mb-10">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Accounts</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
          {accounts.length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No accounts connected yet.</p>
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs text-slate-500 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Name</th><th className="text-left px-6 py-3">Type</th><th className="text-right px-6 py-3">Balance</th></tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-6 py-3 text-brand-black dark:text-white">{a.name}</td>
                    <td className="px-6 py-3 text-slate-500">{a.subtype}</td>
                    <td className="px-6 py-3 text-right font-medium">{fmt(a.current_balance_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section>
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Recent transactions</h2>
        <div className="bg-white dark:bg-gray-900 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
          {recentTx.length === 0 ? (
            <p className="px-6 py-8 text-sm text-slate-500 text-center">No transactions yet.</p>
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-stone-50 dark:bg-gray-800 text-xs text-slate-500 uppercase tracking-wider">
                <tr><th className="text-left px-6 py-3">Date</th><th className="text-left px-6 py-3">Merchant</th><th className="text-left px-6 py-3">Category</th><th className="text-right px-6 py-3">Amount</th></tr>
              </thead>
              <tbody>
                {recentTx.map((t) => {
                  const catName = t.category_id ? catMap.get(t.category_id) ?? null : null;
                  return (
                    <tr key={t.id} className="border-t border-stone-100 dark:border-gray-800">
                      <td className="px-6 py-3 text-slate-500">{t.date}</td>
                      <td className="px-6 py-3 text-brand-black dark:text-white">{t.merchant_name ?? t.name}</td>
                      <td className="px-6 py-3 text-slate-500">{catName ?? "—"}</td>
                      <td className="px-6 py-3 text-right font-medium">{fmt(t.amount_cents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
