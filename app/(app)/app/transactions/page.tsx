import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import TransactionFilters from "./TransactionFilters";
import TransactionList from "./TransactionList";
import CsvImport from "./CsvImport";

export const metadata: Metadata = {
  title: "Transactions",
  robots: { index: false, follow: false },
};

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; account?: string; q?: string }>;
}) {
  const { month, account, q } = await searchParams;
  const supabase = await createClient();

  const now = new Date();
  const activeMonth = month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [year, mon] = activeMonth.split("-").map(Number);
  const monthStart  = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd    = new Date(year, mon, 0).toISOString().split("T")[0];

  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1).toISOString().split("T")[0];

  const [{ data: accounts }, { data: allCategories }, txnResult, { data: recurringData }] = await Promise.all([
    supabase.from("accounts").select("id, name, mask").order("name"),
    supabase.from("categories").select("id, name, icon, color").eq("is_archived", false).order("sort_order"),
    (() => {
      let query = supabase
        .from("transactions")
        .select("id, date, name, merchant_name, amount_cents, pending, notes, category_id, account_id, is_manual, categories(name, color, icon), accounts(name, mask)")
        .gte("date", monthStart)
        .lte("date", monthEnd)
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(500);
      if (account) query = query.eq("account_id", account);
      if (q)       query = (query as any).or(`name.ilike.%${q}%,merchant_name.ilike.%${q}%`);
      return query;
    })(),
    supabase.from("transactions")
      .select("name, merchant_name, date")
      .gte("date", threeMonthsAgo)
      .gt("amount_cents", 0),
  ]);

  const txns = txnResult.data ?? [];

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
    grouped[t.date].push(t);
  }
  const dates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-8 py-8">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Transactions</p>
          <h1 className="text-2xl font-bold text-brand-black dark:text-white">Transaction history</h1>
        </div>
        <div className="flex items-center gap-2 mt-1 shrink-0">
          <CsvImport categories={allCategories ?? []} />
          <a
            href={`/api/transactions/export?month=${activeMonth}`}
            download
            className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-600 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:border-brand-green hover:text-brand-green transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            Export CSV
          </a>
        </div>
      </div>

      <TransactionFilters
        months={months}
        accounts={accounts ?? []}
        activeMonth={activeMonth}
        activeAccount={account ?? ""}
        activeSearch={q ?? ""}
        totalIncome={totalIncome}
        totalSpend={totalSpend}
      />

      {txns.length === 0 ? (
        <div>
          <TransactionList
            grouped={{}}
            dates={[]}
            allCategories={allCategories ?? []}
            recurringSet={recurringSet}
            accounts={accounts ?? []}
            activeMonth={activeMonth}
          />
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-10 text-center text-sm text-slate-500 dark:text-slate-400 mt-4">
            No transactions found for this period.
          </div>
        </div>
      ) : (
        <TransactionList
          grouped={grouped as any}
          dates={dates}
          allCategories={allCategories ?? []}
          recurringSet={recurringSet}
          accounts={accounts ?? []}
          activeMonth={activeMonth}
        />
      )}
    </div>
  );
}
