import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import TransactionFilters from "./TransactionFilters";

export const metadata: Metadata = {
  title: "Transactions",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function formatDateHeader(iso: string) {
  const d = new Date(iso + "T12:00:00");
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  const todayStr     = today.toISOString().split("T")[0];
  const yesterdayStr = yesterday.toISOString().split("T")[0];
  if (iso === todayStr)     return "Today";
  if (iso === yesterdayStr) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; account?: string; q?: string }>;
}) {
  const { month, account, q } = await searchParams;
  const supabase = await createClient();

  const now = new Date();
  const activeMonth   = month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [year, mon]   = activeMonth.split("-").map(Number);
  const monthStart    = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd      = new Date(year, mon, 0).toISOString().split("T")[0];

  const [{ data: accounts }, txnResult] = await Promise.all([
    supabase.from("accounts").select("id, name, mask").order("name"),
    (() => {
      let query = supabase
        .from("transactions")
        .select("id, date, name, merchant_name, amount_cents, pending, account_id, categories(name, color, icon), accounts(name, mask)")
        .gte("date", monthStart)
        .lte("date", monthEnd)
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(500);
      if (account) query = query.eq("account_id", account);
      if (q)       query = (query as any).or(`name.ilike.%${q}%,merchant_name.ilike.%${q}%`);
      return query;
    })(),
  ]);

  const txns = txnResult.data ?? [];

  // Build month navigation (last 6 months)
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { value, label };
  });

  const totalSpend  = txns.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
  const totalIncome = txns.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);

  // Group by date
  const grouped: Record<string, typeof txns> = {};
  for (const t of txns) {
    if (!grouped[t.date]) grouped[t.date] = [];
    grouped[t.date].push(t);
  }
  const dates = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-8 py-8">
      <div className="mb-6">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Transactions</p>
        <h1 className="text-2xl font-bold text-brand-black">Transaction history</h1>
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
        <div className="bg-white rounded-2xl shadow-sm p-10 text-center text-sm text-slate-500">
          No transactions found for this period.
        </div>
      ) : (
        <div className="space-y-6">
          {dates.map((date) => (
            <div key={date}>
              {/* Date header */}
              <div className="flex items-center gap-3 mb-3">
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                  {formatDateHeader(date)}
                </p>
                <div className="flex-1 h-px bg-stone-200" />
                <p className="text-xs text-slate-400">
                  {fmt(grouped[date].filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0))}
                </p>
              </div>

              {/* Transaction rows */}
              <div className="bg-white rounded-2xl shadow-sm divide-y divide-stone-50 overflow-hidden">
                {grouped[date].map((t) => {
                  const cat = t.categories as { name: string; icon: string; color: string } | null;
                  const acct = t.accounts as { name: string; mask: string | null } | null;
                  return (
                    <div key={t.id} className="flex items-center gap-4 px-5 py-3.5 hover:bg-stone-50 transition-colors">
                      {/* Category icon */}
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
                        style={{ backgroundColor: cat?.color ? `${cat.color}18` : "#f5f5f4" }}
                      >
                        {cat?.icon ?? "💳"}
                      </div>

                      {/* Description */}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-black truncate">
                          {t.merchant_name ?? t.name}
                        </p>
                        <div className="flex items-center gap-2 mt-0.5">
                          {cat && (
                            <span
                              className="text-xs font-medium px-1.5 py-0.5 rounded-md"
                              style={{ backgroundColor: `${cat.color}18`, color: cat.color }}
                            >
                              {cat.name}
                            </span>
                          )}
                          {acct && (
                            <span className="text-xs text-slate-400">
                              {acct.name}{acct.mask ? ` ····${acct.mask}` : ""}
                            </span>
                          )}
                          {t.pending && (
                            <span className="text-xs text-amber-600 font-medium">Pending</span>
                          )}
                        </div>
                      </div>

                      {/* Amount */}
                      <p className={`text-sm font-semibold shrink-0 ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black"}`}>
                        {t.amount_cents < 0 ? "+" : ""}{fmt(Math.abs(t.amount_cents))}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
