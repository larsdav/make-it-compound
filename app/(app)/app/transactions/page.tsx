import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { decryptAccountMask } from "@/lib/encryption";
import TransactionFilters from "./TransactionFilters";
import TransactionList from "./TransactionList";
import ActionsMenu from "./ActionsMenu";
import RealtimeMount from "@/components/portal/RealtimeMount";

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
  const userId = user?.id ?? "";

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

  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1).toISOString().split("T")[0];

  const [{ data: accounts }, { data: allCategories }, txnResult, { data: recurringData }] = await Promise.all([
    supabase.from("accounts").select("id, name, mask").order("name"),
    supabase.from("categories").select("id, name, icon, color").eq("is_archived", false).order("sort_order"),
    (() => {
      let query = supabase
        .from("transactions")
        .select("id, date, name, merchant_name, amount_cents, pending, notes, category_id, account_id, is_manual, categories(name, color, icon), accounts(name, mask)")
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1);
      if (dateFrom) query = query.gte("date", dateFrom);
      if (dateTo)   query = query.lte("date", dateTo);
      if (account) query = query.eq("account_id", account);
      if (q)       query = (query as unknown as { or: (filter: string) => typeof query }).or(`name.ilike.%${q}%,merchant_name.ilike.%${q}%`);
      return query;
    })(),
    supabase.from("transactions")
      .select("name, merchant_name, date")
      .gte("date", threeMonthsAgo)
      .gt("amount_cents", 0),
  ]);

  // Surface PostgREST errors instead of silently rendering an empty list.
  // Earlier this swallowed a "Could not find a relationship" error caused by
  // the partitioning migration dropping FKs (fixed in 0031). Any future
  // breakage of the embedded-resource joins will now scream in the logs —
  // unpack message/details/hint/code so the log line is actually readable.
  if (txnResult.error) {
    const e = txnResult.error;
    console.error("[transactions/page] PostgREST query failed:", {
      message: e.message,
      details: (e as { details?: string }).details ?? null,
      hint:    (e as { hint?:    string }).hint    ?? null,
      code:    (e as { code?:    string }).code    ?? null,
    });
  }
  const txns = txnResult.data ?? [];
  const decryptedAccounts = (accounts ?? []).map(a => ({
    ...a,
    mask: a.mask ? decryptAccountMask(a.mask) : null,
  }));

  // Detect recurring: merchant appears in 2+ different calendar months
  const merchantMonths: Record<string, Set<string>> = {};
  for (const t of recurringData ?? []) {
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
            categories={allCategories ?? []}
            accounts={decryptedAccounts.map(a => ({ id: a.id, name: a.name }))}
            transactions={txns as unknown as { date: string; name: string; merchant_name: string | null; amount_cents: number; categories: { name: string } | null; accounts: { name: string; mask: string | null } | null }[]}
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
            allCategories={allCategories ?? []}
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
            grouped={grouped as unknown as Record<string, { id: string; date: string; name: string; merchant_name: string | null; amount_cents: number; pending: boolean; notes: string | null; categories: { name: string; icon: string | null; color: string | null } | null; accounts: { name: string; mask: string | null } | null; category_id: string | null; is_manual?: boolean }[]>}
            dates={dates}
            allCategories={allCategories ?? []}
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
      <RealtimeMount
        tables={[
          { table: "transactions", filter: `user_id=eq.${userId}` },
          "accounts",
        ]}
      />
    </div>
  );
}
