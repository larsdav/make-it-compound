"use client";

import { useState, useTransition, useRef } from "react";
import { useRouter } from "next/navigation";

interface Account {
  id: string;
  name: string;
  mask: string | null;
}

interface Props {
  months: { value: string; label: string }[];
  accounts: Account[];
  activeMonth: string;
  activeAccount: string;
  activeSearch: string;
  totalIncome: number;
  totalSpend: number;
  crossMonth: boolean;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function TransactionFilters({
  months, accounts, activeMonth, activeAccount, activeSearch, totalIncome, totalSpend, crossMonth,
}: Props) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [search, setSearch] = useState(activeSearch);
  const searchRef = useRef<HTMLInputElement>(null);

  if (typeof window !== "undefined") {
    (window as any).__txnSearchFocus = () => searchRef.current?.focus();
  }

  function buildUrl(overrides: { month?: string; account?: string; q?: string; all?: string }) {
    const params = new URLSearchParams();
    const isAll   = overrides.all    ?? (crossMonth ? "1" : "");
    const month   = overrides.month  ?? activeMonth;
    const account = overrides.account ?? activeAccount;
    const q       = "q" in overrides ? overrides.q : search;
    if (isAll) params.set("all", "1"); else params.set("month", month);
    if (account) params.set("account", account);
    if (q) params.set("q", q);
    return `/app/transactions?${params.toString()}`;
  }

  function navigate(overrides: { month?: string; account?: string; q?: string; all?: string }) {
    startTransition(() => router.push(buildUrl(overrides)));
  }

  const hasStats = totalIncome > 0 || totalSpend > 0;

  return (
    <div className="bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-2xl shadow-sm dark:shadow-none mb-6 overflow-hidden">
      {/* Search bar */}
      <div className="px-4 pt-4 pb-3">
        <div className="relative">
          <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-slate-500 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            ref={searchRef}
            type="search"
            placeholder="Search by merchant or name… (press / to focus)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") navigate({ q: search }); }}
            onBlur={() => { if (search !== activeSearch) navigate({ q: search }); }}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 bg-stone-50 dark:bg-gray-800 text-sm text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent transition"
          />
        </div>
      </div>

      {/* Divider */}
      <div className="border-t border-stone-100 dark:border-gray-800" />

      {/* Controls row */}
      <div className="px-4 py-2.5 flex flex-wrap items-center gap-2">
        {/* Month picker */}
        {!crossMonth && (
          <select
            value={activeMonth}
            onChange={(e) => navigate({ month: e.target.value })}
            onFocus={() => {
              const idx = months.findIndex(m => m.value === activeMonth);
              if (idx > 0)                 router.prefetch(buildUrl({ month: months[idx - 1].value }));
              if (idx < months.length - 1) router.prefetch(buildUrl({ month: months[idx + 1].value }));
            }}
            className="text-sm border border-stone-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          >
            {months.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        )}

        {/* Account picker */}
        {!crossMonth && accounts.length > 0 && (
          <select
            value={activeAccount}
            onChange={(e) => navigate({ account: e.target.value })}
            className="text-sm border border-stone-200 dark:border-gray-600 rounded-lg px-3 py-1.5 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          >
            <option value="">All accounts</option>
            {accounts.map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>
            ))}
          </select>
        )}

        {/* All-months toggle */}
        <button
          type="button"
          onClick={() => navigate(crossMonth ? { all: "" } : { all: "1" })}
          title={crossMonth ? "Back to month view" : "Search across all months"}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
            crossMonth
              ? "bg-brand-green text-white border-brand-green"
              : "bg-white dark:bg-gray-800 border-stone-200 dark:border-gray-600 text-slate-500 dark:text-slate-400 hover:border-brand-green hover:text-brand-green"
          }`}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          {crossMonth ? "All time" : "All months"}
        </button>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Summary stats — inline on the right */}
        {hasStats && (
          <div className="flex items-center gap-2">
            {totalIncome > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-100 dark:border-emerald-800/40">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">In</span>
                <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">{fmt(totalIncome)}</span>
              </div>
            )}
            {totalSpend > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-stone-50 dark:bg-gray-800 border border-stone-200 dark:border-gray-700">
                <span className="text-[11px] text-slate-400 dark:text-slate-500 font-medium">Out</span>
                <span className="text-xs font-bold text-brand-black dark:text-white">{fmt(totalSpend)}</span>
              </div>
            )}
            {crossMonth && (
              <span className="text-[11px] text-slate-400 dark:text-slate-500 font-medium">All months</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
