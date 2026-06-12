"use client";

/**
 * Semantic "smart matches" panel on the transactions page (Gap 9).
 *
 * Rendered only while a keyword search (?q=) is active. Fetches
 * POST /api/app/transactions/search — Vectorize similarity scoped to the
 * user's budget method — and shows the top matches the keyword filter can't
 * catch (Plaid's raw merchant strings rarely contain the search word).
 * Each hit carries the method bucket/category pill from the embedding
 * metadata. Strictly an enhancement: any failure renders nothing and the
 * keyword results below stand alone.
 */

import { useEffect, useState } from "react";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import type { TransactionSearchResponse, TransactionSearchResult } from "@/schemas/api/responses";

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
}

export default function SmartSearchResults({ query }: { query: string }) {
  // Results are keyed to the query they were fetched for — stale results
  // for a previous query simply stop rendering instead of being cleared
  // synchronously in the effect (react-hooks/set-state-in-effect).
  const [fetched, setFetched] = useState<{ query: string; results: TransactionSearchResult[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (query.trim().length < 3) return; // too short to mean anything semantically

    void (async () => {
      try {
        const res = await fetch("/api/app/transactions/search", {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify({ query, limit: 8 }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as TransactionSearchResponse;
        if (!cancelled) setFetched({ query, results: data.transactions });
      } catch {
        // AI search is never on the critical path — fail silently.
      }
    })();
    return () => { cancelled = true; };
  }, [query]);

  if (!fetched || fetched.query !== query || fetched.results.length === 0) return null;
  const results = fetched.results;

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none mb-4 overflow-hidden">
      <div className="px-5 pt-4 pb-2 flex items-center gap-2">
        <span aria-hidden="true" className="text-base">✨</span>
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Smart Matches</h2>
        <span className="text-xs text-gray-400 dark:text-ink-50/50">
          similar to &ldquo;{query}&rdquo;
        </span>
      </div>
      <ul className="divide-y divide-stone-100 dark:divide-white/8">
        {results.map((t) => (
          <li key={t.id} className="px-5 py-2.5 flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">
                {t.merchantName ?? t.name}
              </p>
              <p className="text-xs text-gray-400 dark:text-ink-50/50">
                {t.date}
                {t.category ? ` · ${t.category.name}` : ""}
              </p>
            </div>
            {t.bucketOrCategory && (
              <span
                className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 shrink-0 max-w-[10rem] truncate"
                title={t.budgetMethod ? `${BUDGET_METHOD_INFO[t.budgetMethod].name} · ${t.bucketOrCategory}` : t.bucketOrCategory}
              >
                {t.bucketOrCategory}
              </span>
            )}
            <span className={`text-sm font-semibold shrink-0 ${t.amountCents < 0 ? "text-emerald-600 dark:text-emerald-400" : "text-brand-black dark:text-ink-50"}`}>
              {t.amountCents < 0 ? "+" : ""}{fmt(t.amountCents)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
