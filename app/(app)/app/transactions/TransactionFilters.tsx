"use client";

import { useState, useTransition } from "react";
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
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function TransactionFilters({
  months, accounts, activeMonth, activeAccount, activeSearch, totalIncome, totalSpend,
}: Props) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [search, setSearch] = useState(activeSearch);

  function buildUrl(overrides: { month?: string; account?: string; q?: string }) {
    const params = new URLSearchParams();
    const month   = overrides.month   ?? activeMonth;
    const account = overrides.account ?? activeAccount;
    const q       = overrides.q       ?? search;
    params.set("month", month);
    if (account) params.set("account", account);
    if (q) params.set("q", q);
    return `/app/transactions?${params.toString()}`;
  }

  function navigate(overrides: { month?: string; account?: string; q?: string }) {
    startTransition(() => router.push(buildUrl(overrides)));
  }

  return (
    <div className="space-y-3 mb-6">
      {/* Search */}
      <div className="relative">
        <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          type="search"
          placeholder="Search transactions…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") navigate({ q: search }); }}
          onBlur={() => { if (search !== activeSearch) navigate({ q: search }); }}
          className="w-full pl-10 pr-4 py-2.5 border border-stone-200 dark:border-gray-600 rounded-xl bg-white dark:bg-gray-800 text-sm text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>

      {/* Filters row */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={activeMonth}
          onChange={(e) => navigate({ month: e.target.value })}
          className="text-sm border border-stone-200 dark:border-gray-600 rounded-xl px-3 py-2 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
        >
          {months.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>

        <select
          value={activeAccount}
          onChange={(e) => navigate({ account: e.target.value })}
          className="text-sm border border-stone-200 dark:border-gray-600 rounded-xl px-3 py-2 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
        >
          <option value="">All accounts</option>
          {accounts.map(a => (
            <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>
          ))}
        </select>
      </div>

      {/* Summary stats */}
      <div className="flex items-center gap-4 text-sm">
        <div className="bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-xl px-3 py-2 flex items-center gap-2">
          <span className="text-xs text-slate-400 dark:text-slate-500">Income</span>
          <span className="font-semibold text-brand-green">{fmt(totalIncome)}</span>
        </div>
        <div className="bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-xl px-3 py-2 flex items-center gap-2">
          <span className="text-xs text-slate-400 dark:text-slate-500">Spent</span>
          <span className="font-semibold text-brand-black dark:text-white">{fmt(totalSpend)}</span>
        </div>
      </div>
    </div>
  );
}
