"use client";

import { useMemo, useState } from "react";

interface TxRow {
  id: string;
  date: string;
  name: string;
  merchant_name: string | null;
  amount_cents: number;
  category_id: string | null;
  category_name: string | null;
  /** Category breakdown when the row is split (parent category_id is null). */
  splits?: Array<{ category_id: string | null; category_name: string | null; amount_cents: number }>;
}

interface Props {
  transactions: TxRow[];
  categories: Array<{ id: string; name: string }>;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

const PAGE_SIZE = 25;

export default function ClientTransactions({ transactions, categories }: Props) {
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [monthFilter, setMonthFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const [page, setPage] = useState<number>(0);

  // Build available months from the transaction list.
  const months = useMemo(() => {
    const seen = new Set<string>();
    for (const t of transactions) {
      seen.add(t.date.slice(0, 7)); // YYYY-MM
    }
    return Array.from(seen).sort().reverse();
  }, [transactions]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return transactions.filter((t) => {
      if (categoryFilter !== "all") {
        // A split row matches the category filter if ANY leg is that category.
        const matchesParent = t.category_id === categoryFilter;
        const matchesSplitLeg = (t.splits ?? []).some((s) => s.category_id === categoryFilter);
        if (!matchesParent && !matchesSplitLeg) return false;
      }
      if (monthFilter !== "all" && !t.date.startsWith(monthFilter)) return false;
      if (q) {
        const splitNames = (t.splits ?? []).map((s) => s.category_name ?? "").join(" ");
        const hay = `${t.merchant_name ?? ""} ${t.name} ${t.category_name ?? ""} ${splitNames}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [transactions, categoryFilter, monthFilter, query]);

  // Clamp the current page whenever the filtered set shrinks below it.
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const paged = visible.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  function resetPageThen(fn: () => void) {
    setPage(0);
    fn();
  }

  return (
    <section>
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-paper">Recent Transactions</h2>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <input
            type="search"
            value={query}
            onChange={(e) => resetPageThen(() => setQuery(e.target.value))}
            placeholder="Search merchant or category…"
            aria-label="Search transactions"
            className="rounded-lg border border-stone-200 dark:border-dark-200 px-3 py-1.5 text-xs bg-white dark:bg-dark-700 text-brand-black dark:text-paper focus:outline-none focus:ring-2 focus:ring-brand-green min-w-[180px]"
          />
          <select
            value={monthFilter}
            onChange={(e) => resetPageThen(() => setMonthFilter(e.target.value))}
            className="rounded-lg border border-stone-200 dark:border-dark-200 px-3 py-1.5 text-xs bg-white dark:bg-dark-700 text-brand-black dark:text-paper focus:outline-none focus:ring-2 focus:ring-brand-green"
            aria-label="Filter by month"
          >
            <option value="all">All months</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {new Date(m + "-02").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}
              </option>
            ))}
          </select>
          <select
            value={categoryFilter}
            onChange={(e) => resetPageThen(() => setCategoryFilter(e.target.value))}
            className="rounded-lg border border-stone-200 dark:border-dark-200 px-3 py-1.5 text-xs bg-white dark:bg-dark-700 text-brand-black dark:text-paper focus:outline-none focus:ring-2 focus:ring-brand-green"
            aria-label="Filter by category"
          >
            <option value="all">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="bg-white dark:bg-dark-700 rounded-2xl overflow-hidden shadow-sm overflow-x-auto">
        {visible.length === 0 ? (
          <p className="px-6 py-8 text-sm text-gray-500 dark:text-paper/70 text-center">No transactions match this filter.</p>
        ) : (
          <table className="w-full min-w-[480px] text-sm">
            <thead className="bg-stone-50 dark:bg-dark-600 text-xs text-gray-500 dark:text-paper/70 uppercase tracking-wider">
              <tr>
                <th className="text-left px-6 py-3">Date</th>
                <th className="text-left px-6 py-3">Merchant</th>
                <th className="text-left px-6 py-3">Category</th>
                <th className="text-right px-6 py-3">Amount</th>
              </tr>
            </thead>
            <tbody>
              {paged.map((t) => (
                <tr key={t.id} className="border-t border-stone-100 dark:border-dark-300">
                  <td className="px-6 py-3 text-gray-500 dark:text-paper/70">{t.date}</td>
                  <td className="px-6 py-3 text-brand-black dark:text-paper">{t.merchant_name ?? t.name}</td>
                  <td className="px-6 py-3 text-gray-500 dark:text-paper/70">
                    {(t.splits ?? []).length > 0 ? (
                      <span className="flex flex-col gap-0.5">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-paper/70">⇄ Split</span>
                        {t.splits!.map((s, i) => (
                          <span key={i} className="text-xs">
                            {(s.category_name ?? "Uncategorized")} · {fmt(Math.abs(s.amount_cents))}
                          </span>
                        ))}
                      </span>
                    ) : (
                      t.category_name ?? "—"
                    )}
                  </td>
                  <td className="px-6 py-3 text-right font-medium tabular-nums">{fmt(t.amount_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {visible.length > 0 && (
        <div className="flex items-center justify-between gap-3 mt-3 text-xs text-gray-500 dark:text-paper/70">
          <span className="tabular-nums">
            {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, visible.length)} of {visible.length}
          </span>
          {pageCount > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage(safePage - 1)}
                disabled={safePage === 0}
                className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-dark-200 font-semibold disabled:opacity-40 hover:bg-stone-50 dark:hover:bg-dark-600"
              >
                ← Prev
              </button>
              <span className="tabular-nums">Page {safePage + 1} / {pageCount}</span>
              <button
                type="button"
                onClick={() => setPage(safePage + 1)}
                disabled={safePage >= pageCount - 1}
                className="px-3 py-1.5 rounded-lg border border-stone-200 dark:border-dark-200 font-semibold disabled:opacity-40 hover:bg-stone-50 dark:hover:bg-dark-600"
              >
                Next →
              </button>
            </div>
          )}
        </div>
      )}

      {transactions.length === 300 && (
        <p className="text-xs text-gray-500 dark:text-paper/70 mt-2 text-right">Showing the most recent 300 transactions.</p>
      )}
    </section>
  );
}
