"use client";

import { useState, useTransition, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import CategoryOptions from "@/components/app/CategoryOptions";

interface Account {
  id: string;
  name: string;
  mask: string | null;
}

interface Category {
  id:   string;
  name: string;
  icon: string;
}

interface Props {
  months: { value: string; label: string }[];
  accounts: Account[];
  categories: Category[];
  activeMonth: string;
  activeAccount: string;
  activeCategory: string;
  activeSearch: string;
  totalIncome: number;
  totalSpend: number;
  crossMonth: boolean;
  activeFrom: string;
  activeTo: string;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function TransactionFilters({
  months, accounts, categories, activeMonth, activeAccount, activeCategory, activeSearch, totalIncome, totalSpend, crossMonth, activeFrom, activeTo,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [search, setSearch] = useState(activeSearch);
  const [dateFrom, setDateFrom] = useState(activeFrom);
  const [dateTo, setDateTo] = useState(activeTo);
  const [showDateRange, setShowDateRange] = useState(!!activeFrom || !!activeTo);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__txnSearchFocus = () => searchRef.current?.focus();
  }, []);

  function buildUrl(overrides: {
    month?: string; account?: string; category?: string; q?: string; all?: string;
    from?: string; to?: string;
  }) {
    const params = new URLSearchParams();
    const isAll    = overrides.all      ?? (crossMonth ? "1" : "");
    const month    = overrides.month    ?? activeMonth;
    const account  = overrides.account  ?? activeAccount;
    const cat      = "category" in overrides ? overrides.category : activeCategory;
    const q        = "q"        in overrides ? overrides.q        : search;
    const from     = "from"     in overrides ? overrides.from     : dateFrom;
    const to       = "to"       in overrides ? overrides.to       : dateTo;

    if (from && to) {
      params.set("from", from);
      params.set("to", to);
    } else if (isAll) {
      params.set("all", "1");
    } else {
      params.set("month", month);
    }
    if (account) params.set("account", account);
    if (cat)     params.set("category", cat);
    if (q)       params.set("q", q);
    return `/app/transactions?${params.toString()}`;
  }

  function navigate(overrides: { month?: string; account?: string; category?: string; q?: string; all?: string; from?: string; to?: string }) {
    startTransition(() => router.replace(buildUrl(overrides)));
  }

  function applyDateRange() {
    if (dateFrom && dateTo) navigate({ from: dateFrom, to: dateTo });
  }

  function clearDateRange() {
    setDateFrom("");
    setDateTo("");
    setShowDateRange(false);
    navigate({ from: "", to: "" });
  }

  const hasStats = totalIncome > 0 || totalSpend > 0;
  const hasCustomRange = !!activeFrom && !!activeTo;

  // Reset every filter back to the default month view in one click. Keeps
  // the user on the month they were browsing rather than snapping to "now".
  function clearAll() {
    setSearch("");
    setDateFrom("");
    setDateTo("");
    setShowDateRange(false);
    startTransition(() => router.push(`/app/transactions?month=${activeMonth}`));
  }

  // Summarise the non-default filters as removable chips so the user can
  // see — and undo — exactly what's narrowing the list. The month picker
  // is always set to something, so it isn't represented as a chip.
  const accountName  = accounts.find((a) => a.id === activeAccount)?.name;
  const categoryName = activeCategory === "uncategorized"
    ? "Uncategorized"
    : categories.find((c) => c.id === activeCategory)?.name;
  const chips: { key: string; label: string; onRemove: () => void }[] = [];
  if (activeSearch) chips.push({ key: "q", label: `"${activeSearch}"`, onRemove: () => { setSearch(""); navigate({ q: "" }); } });
  if (activeAccount && accountName) chips.push({ key: "account", label: accountName, onRemove: () => navigate({ account: "" }) });
  if (activeCategory && categoryName) chips.push({ key: "category", label: categoryName, onRemove: () => navigate({ category: "" }) });
  if (hasCustomRange) chips.push({ key: "range", label: `${activeFrom} – ${activeTo}`, onRemove: clearDateRange });
  if (crossMonth) chips.push({ key: "all", label: "All Time", onRemove: () => navigate({ all: "" }) });

  return (
    <div
      aria-busy={isPending}
      className={`bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 rounded-2xl shadow-sm dark:shadow-none mb-6 overflow-hidden relative transition-opacity ${isPending ? "opacity-80" : ""}`}
    >
      {/* In-flight indicator: a thin animated bar at the top + dim the filter card.
          Makes filter clicks feel instant even when the server re-render
          takes 1–3s. */}
      <style>{`@keyframes txn-filter-slide { 0%{transform:translateX(-100%)} 100%{transform:translateX(400%)} }`}</style>
      {isPending && (
        <div aria-hidden="true" className="absolute top-0 left-0 right-0 h-0.5 overflow-hidden bg-brand-green/15 z-10">
          <div className="h-full w-1/3 bg-brand-green" style={{ animation: "txn-filter-slide 1s linear infinite" }} />
        </div>
      )}
      {/* Search bar */}
      <div className="px-4 pt-4 pb-3">
        <div className="relative">
          <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 dark:text-ink-50/65 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            ref={searchRef}
            type="search"
            placeholder="Search transactions…"
            value={search}
            onChange={(e) => {
              const v = e.target.value;
              setSearch(v);
              // Debounce 400ms — typing "Walmart" now fires ONE query instead
              // of seven. Enter / blur still commit immediately.
              if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
              searchDebounceRef.current = setTimeout(() => {
                if (v !== activeSearch) navigate({ q: v });
              }, 400);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
                navigate({ q: search });
              }
            }}
            onBlur={() => {
              if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
              if (search !== activeSearch) navigate({ q: search });
            }}
            className="w-full pl-10 pr-14 py-2.5 rounded-xl border border-stone-200 dark:border-white/5 bg-stone-50 dark:bg-ink-750 text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent transition"
          />
        </div>
      </div>

      <div className="border-t border-stone-100 dark:border-white/8" />

      {/* Controls row */}
      <div className="px-4 py-2.5 flex flex-wrap items-center gap-2">

        {/* Date range picker (shown when toggled or active) */}
        {showDateRange || hasCustomRange ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            <input
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => setDateFrom(e.target.value)}
              onBlur={applyDateRange}
              className="text-sm border border-stone-200 dark:border-white/5 rounded-lg px-3 py-1.5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            <span className="text-xs text-gray-400">to</span>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => setDateTo(e.target.value)}
              onBlur={applyDateRange}
              className="text-sm border border-stone-200 dark:border-white/5 rounded-lg px-3 py-1.5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
            <button
              type="button"
              onClick={clearDateRange}
              className="text-xs text-gray-400 hover:text-rose-500 transition-colors p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg"
              aria-label="Clear date range"
            >
              ✕
            </button>
          </div>
        ) : (
          <>
            {/* Month picker */}
            {!crossMonth && (
              <select
                aria-label="Filter by month"
                value={activeMonth}
                onChange={(e) => navigate({ month: e.target.value })}
                className="text-sm border border-stone-200 dark:border-white/5 rounded-lg px-3 py-1.5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
              >
                {months.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            )}

            {/* Date range toggle button */}
            {!crossMonth && (
              <button
                type="button"
                onClick={() => setShowDateRange(true)}
                title="Custom Date Range"
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-white dark:bg-ink-750 border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-brand-green hover:text-brand-green transition-colors"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                Range
              </button>
            )}
          </>
        )}

        {/* Account picker */}
        {accounts.length > 0 && (
          <select
            value={activeAccount}
            onChange={(e) => navigate({ account: e.target.value })}
            aria-label="Filter by account"
            className="text-sm border border-stone-200 dark:border-white/5 rounded-lg px-3 py-1.5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
          >
            <option value="">All Accounts</option>
            {accounts.map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>
            ))}
          </select>
        )}

        {/* Category picker — populated from the user's categories +
            a sentinel "Uncategorized" for rows where category_id IS NULL. */}
        {categories.length > 0 && (
          <select
            value={activeCategory}
            onChange={(e) => navigate({ category: e.target.value })}
            aria-label="Filter by category"
            className="text-sm border border-stone-200 dark:border-white/5 rounded-lg px-3 py-1.5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
          >
            <option value="">All Categories</option>
            <option value="uncategorized">Uncategorized</option>
            <CategoryOptions categories={categories} />
          </select>
        )}

        {/* All-months toggle */}
        {!hasCustomRange && (
          <button
            type="button"
            onClick={() => navigate(crossMonth ? { all: "" } : { all: "1" })}
            title={crossMonth ? "Back to month view" : "Search across all months"}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              crossMonth
                ? "bg-brand-green dark:bg-pine-deep text-white border-brand-green"
                : "bg-white dark:bg-ink-750 border-stone-200 dark:border-white/5 text-gray-500 dark:text-ink-50/65 hover:border-brand-green hover:text-brand-green"
            }`}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            {crossMonth ? "All Time" : "All Months"}
          </button>
        )}

        <div className="flex-1" />

        {/* Summary stats */}
        {hasStats && (
          <div className="flex items-center gap-2">
            {totalIncome > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-800/40">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">In</span>
                <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">{fmt(totalIncome)}</span>
              </div>
            )}
            {totalSpend > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-stone-50 dark:bg-ink-750 border border-stone-200 dark:border-white/5">
                <span className="text-[11px] text-gray-500 dark:text-ink-50/65 font-medium">Out</span>
                <span className="text-xs font-bold text-brand-black dark:text-ink-50">{fmt(totalSpend)}</span>
              </div>
            )}
            {/* Net — the headline budgeting number: did money come in or go
                out over this window? Green when positive, rose when negative. */}
            {totalIncome > 0 && totalSpend > 0 && (() => {
              const net = totalIncome - totalSpend;
              const positive = net >= 0;
              return (
                <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border ${
                  positive
                    ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-100 dark:border-emerald-800/40"
                    : "bg-rose-50 dark:bg-rose-950/30 border-rose-100 dark:border-rose-800/40"
                }`}>
                  <span className={`text-[11px] font-medium ${positive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>Net</span>
                  <span className={`text-xs font-bold ${positive ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
                    {positive ? "+" : "−"}{fmt(Math.abs(net))}
                  </span>
                </div>
              );
            })()}
            {(crossMonth || hasCustomRange) && (
              <span className="text-[11px] text-gray-500 dark:text-ink-50/65 font-medium">
                {hasCustomRange ? `${activeFrom} – ${activeTo}` : "All Months"}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Active-filter chips — removable summary of everything narrowing the
          list, plus a one-click "Clear all". */}
      {chips.length > 0 && (
        <>
          <div className="border-t border-stone-100 dark:border-white/8" />
          <div className="px-4 py-2.5 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-ink-50/50 mr-0.5">Filters</span>
            {chips.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={c.onRemove}
                aria-label={`Remove filter ${c.label}`}
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-stone-100 dark:bg-ink-750 text-xs font-medium text-gray-600 dark:text-ink-50/80 hover:bg-stone-200 dark:hover:bg-ink-700 transition-colors max-w-[12rem]"
              >
                <span className="truncate">{c.label}</span>
                <span className="text-gray-400 shrink-0" aria-hidden="true">✕</span>
              </button>
            ))}
            <button
              type="button"
              onClick={clearAll}
              className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-rose-500 transition-colors ml-1"
            >
              Clear All
            </button>
          </div>
        </>
      )}
    </div>
  );
}
