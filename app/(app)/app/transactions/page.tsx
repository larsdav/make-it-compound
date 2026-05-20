import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import TransactionFilters from "./TransactionFilters";
import TransactionList from "./TransactionList";
import ActionsMenu from "./ActionsMenu";

export const metadata: Metadata = {
  title: "Transactions",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 50;

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; account?: string; q?: string; all?: string; page?: string; from?: string; to?: string }>;
}) {
  const { month, account, q, all, page: pageParam, from, to } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  const userId = user.id;
  const env = await getEnvAsync();

  const now = new Date();
  const activeMonth = month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [year, mon] = activeMonth.split("-").map(Number) as [number, number];
  const monthStart  = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd    = new Date(year, mon, 0).toISOString().split("T")[0]!;
  const crossMonth  = all === "1";
  // Custom date range overrides month picker when both from+to are set
  const dateFrom = from ?? (crossMonth ? undefined : monthStart);
  const dateTo   = to   ?? (crossMonth ? undefined : monthEnd);
  const currentPage = Math.max(1, parseInt(pageParam ?? "1", 10));
  const offset      = (currentPage - 1) * PAGE_SIZE;

  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1).toISOString().split("T")[0]!;

  type RawAccount = { id: string; name: string; mask: string | null };
  type RawCategory = { id: string; name: string; icon: string; color: string };
  type RawTxn = {
    id: string;
    date: string;
    name: string;
    merchant_name: string | null;
    amount_cents: number;
    pending: number;
    notes: string | null;
    category_id: string | null;
    account_id: string;
    is_manual: number;
  };

  // Build the dynamic transaction query for compound-ledger.
  const filters: string[] = ["user_id = ?"];
  const params: unknown[] = [userId];
  if (dateFrom) { filters.push("date >= ?"); params.push(dateFrom); }
  if (dateTo)   { filters.push("date <= ?"); params.push(dateTo); }
  if (account)  { filters.push("account_id = ?"); params.push(account); }
  if (q) {
    // Substring search, case-insensitive. We strip SQL LIKE wildcards from
    // the user input rather than dealing with ESCAPE syntax — SQLite's
    // ESCAPE clause takes exactly one char and dialect quirks across D1
    // caused intermittent server errors. Worst case: a user searching for
    // literal "%" gets matches for any string. Acceptable trade-off.
    const safeQ = q.replace(/[%_]/g, "");
    const like = `%${safeQ.toLowerCase()}%`;
    filters.push("(LOWER(name) LIKE ? OR LOWER(IFNULL(merchant_name,'')) LIKE ?)");
    params.push(like, like);
  }
  const whereSql = filters.join(" AND ");

  const [accountsRes, categoriesRes, txnsRes, recurringRes] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT id, name, mask FROM accounts WHERE user_id = ? ORDER BY name")
      .bind(userId)
      .all<RawAccount>(),
    env.DB_CORE
      .prepare(
        `SELECT id, name, icon, color FROM categories
         WHERE user_id = ? AND is_archived = 0 ORDER BY sort_order`,
      )
      .bind(userId)
      .all<RawCategory>(),
    env.DB_LEDGER
      .prepare(
        `SELECT id, date, name, merchant_name, amount_cents, pending, notes,
                category_id, account_id, is_manual
         FROM transactions WHERE ${whereSql}
         ORDER BY date DESC, created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, PAGE_SIZE, offset)
      .all<RawTxn>(),
    env.DB_LEDGER
      .prepare(
        // LIMIT 1000 to defend against blow-up on large users — the recurring
        // detector only needs distinct merchant×month tuples and a few
        // thousand rows is plenty even for a heavy spender.
        `SELECT name, merchant_name, date FROM transactions
         WHERE user_id = ? AND date >= ? AND amount_cents > 0
         ORDER BY date DESC LIMIT 1000`,
      )
      .bind(userId, threeMonthsAgo)
      .all<{ name: string; merchant_name: string | null; date: string }>(),
  ]);

  const allCategories = categoriesRes.results ?? [];
  const accountsList = accountsRes.results ?? [];
  const recurringData = recurringRes.results ?? [];

  // Hydrate join shapes the rendering code expects.
  const catById = new Map(allCategories.map((c) => [c.id, c]));
  const accountById = new Map(accountsList.map((a) => [a.id, a]));
  const txns = (txnsRes.results ?? []).map((t) => {
    const cat = t.category_id ? catById.get(t.category_id) ?? null : null;
    const acc = accountById.get(t.account_id) ?? null;
    return {
      ...t,
      pending: t.pending === 1,
      is_manual: t.is_manual === 1,
      categories: cat ? { name: cat.name, color: cat.color, icon: cat.icon } : null,
      accounts: acc
        ? { name: acc.name, mask: acc.mask ? decryptAccountMask(acc.mask) : null }
        : null,
    };
  });

  const decryptedAccounts = accountsList.map((a) => ({
    ...a,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));

  // Detect recurring: merchant appears in 2+ different calendar months
  const merchantMonths: Record<string, Set<string>> = {};
  for (const t of recurringData) {
    const key = (t.merchant_name ?? t.name).toLowerCase().trim();
    const mo  = t.date.slice(0, 7);
    if (!merchantMonths[key]) merchantMonths[key] = new Set();
    merchantMonths[key].add(mo);
  }
  const recurringSet = Object.entries(merchantMonths)
    .filter(([, months]) => months.size >= 2)
    .map(([name]) => name);

  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { value, label };
  });

  const totalSpend  = txns.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = txns.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);

  const grouped: Record<string, typeof txns> = {};
  for (const t of txns) {
    if (!grouped[t.date]) grouped[t.date] = [];
    grouped[t.date]!.push(t);
  }
  const dates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  // Duplicate detection: same merchant + same amount within 3 days
  const duplicateIds = new Set<string>();
  for (let i = 0; i < txns.length; i++) {
    for (let j = i + 1; j < txns.length; j++) {
      const a = txns[i]!, b = txns[j]!;
      const dayDiff = Math.abs(new Date(a.date).getTime() - new Date(b.date).getTime()) / 86400000;
      if (dayDiff > 3) break;
      const aKey = (a.merchant_name ?? a.name).toLowerCase().trim();
      const bKey = (b.merchant_name ?? b.name).toLowerCase().trim();
      if (aKey === bKey && a.amount_cents === b.amount_cents && a.amount_cents > 0) {
        duplicateIds.add(a.id);
        duplicateIds.add(b.id);
      }
    }
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Transactions</p>
          <h1 className="text-2xl font-bold text-brand-black dark:text-white">Transaction history</h1>
        </div>
        <div className="flex items-center gap-2 mt-1 shrink-0">
          <ActionsMenu
            month={activeMonth}
            categories={allCategories}
            accounts={decryptedAccounts.map(a => ({ id: a.id, name: a.name }))}
            transactions={txns}
            totalIncome={totalIncome}
            totalSpend={totalSpend}
          />
        </div>
      </div>

      <TransactionFilters
        months={months}
        accounts={decryptedAccounts}
        activeMonth={activeMonth}
        activeAccount={account ?? ""}
        activeSearch={q ?? ""}
        totalIncome={totalIncome}
        totalSpend={totalSpend}
        crossMonth={crossMonth}
        activeFrom={from ?? ""}
        activeTo={to ?? ""}
      />

      {txns.length === 0 ? (
        <div>
          <TransactionList
            grouped={{}}
            dates={[]}
            allCategories={allCategories}
            recurringSet={recurringSet}
            accounts={decryptedAccounts}
            activeMonth={activeMonth}
            duplicateIds={new Set()}
          />
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-10 text-center mt-4">
            <div className="w-12 h-12 rounded-2xl bg-stone-100 dark:bg-gray-800 flex items-center justify-center mx-auto mb-3 text-2xl">📋</div>
            <p className="text-sm font-semibold text-brand-black dark:text-white mb-1">No transactions yet</p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mb-4 max-w-xs mx-auto">
              {q || account ? "No results match your filters — try adjusting the month or search." : "Add your first transaction or change the month above."}
            </p>
            {!q && !account && (
              <button
                type="button"
                onClick={undefined}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
              >
                ↑ Add a transaction above
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <TransactionList
            grouped={grouped}
            dates={dates}
            allCategories={allCategories}
            recurringSet={recurringSet}
            accounts={decryptedAccounts}
            activeMonth={activeMonth}
            duplicateIds={duplicateIds}
          />

          {/* Pagination */}
          {(txns.length === PAGE_SIZE || currentPage > 1) && (
            <div className="flex items-center justify-center gap-2 mt-6">
              {currentPage > 1 && (
                <Link
                  href={`/app/transactions?${new URLSearchParams({
                    ...(crossMonth ? { all: "1" } : { month: activeMonth }),
                    ...(q ? { q } : {}),
                    ...(account ? { account } : {}),
                    page: String(currentPage - 1),
                  }).toString()}`}
                  className="flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:border-brand-green hover:text-brand-green transition-colors"
                >
                  ← Prev
                </Link>
              )}
              <span className="text-sm text-slate-400 dark:text-slate-500 px-2">Page {currentPage}</span>
              {txns.length === PAGE_SIZE && (
                <Link
                  href={`/app/transactions?${new URLSearchParams({
                    ...(crossMonth ? { all: "1" } : { month: activeMonth }),
                    ...(q ? { q } : {}),
                    ...(account ? { account } : {}),
                    page: String(currentPage + 1),
                  }).toString()}`}
                  className="flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:border-brand-green hover:text-brand-green transition-colors"
                >
                  Next →
                </Link>
              )}
            </div>
          )}
        </>
      )}
      {/* Scope the transactions subscription to this user's rows server-side
          so the broadcast itself is filtered, not just RLS at the client. */}
    </div>
  );
}
