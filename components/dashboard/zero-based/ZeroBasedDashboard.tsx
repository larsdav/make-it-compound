"use client";

/**
 * Zero-based dashboard view — rendered on /app when the user's resolved
 * budget method is zero_based with a completed setup. Method-specific UI
 * lives under components/dashboard/zero-based/ (one folder per method —
 * CLAUDE.md rule; don't fold method logic into shared components).
 *
 * Self-fetches GET /api/zero-based/summary, which also runs the lazy
 * Workers-AI mapping pass over unmapped current-month transactions — that
 * can take a couple seconds, so it stays off the RSC hot path behind this
 * skeleton. Transactions the AI couldn't confidently place (< 0.7) appear
 * in "Needs a category" with a manual picker.
 */

import { useCallback, useEffect, useState } from "react";
import { fmtCentsRound } from "@/lib/format";
import SetupIncompleteSection from "@/components/errors/SetupIncompleteSection";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import type { ZeroBasedSummaryResponse } from "@/schemas/api/responses";

function barColor(spent: number, budget: number): string {
  if (budget <= 0) return "bg-stone-300 dark:bg-ink-700";
  const ratio = spent / budget;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

export default function ZeroBasedDashboard() {
  const [data, setData] = useState<ZeroBasedSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/zero-based/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<ZeroBasedSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  // Inline target edits (BudgetTargetsSection below this dashboard on
  // /app/budget) broadcast a saved event — refetch so the rows reconcile.
  useTargetsSavedListener(useCallback(() => load(true), [load]));

  async function assign(transactionId: string, categoryId: string) {
    if (!categoryId || !data) return;
    const previous = data;
    const txn = data.unmapped.find((t) => t.id === transactionId);
    if (!txn) return;
    // Optimistic: move the transaction onto the category immediately; the
    // post-success reload reconciles with server truth, and a failure
    // restores the snapshot (2026-06-12 audit — Gap 14 §4.1).
    setAssignError(null);
    setAssigning(transactionId);
    setData({
      ...data,
      unmapped: data.unmapped.filter((t) => t.id !== transactionId),
      categories: data.categories.map((c) =>
        c.id === categoryId
          ? { ...c, spentCents: c.spentCents + txn.amountCents, remainingCents: c.remainingCents - txn.amountCents }
          : c,
      ),
    });
    try {
      const res = await fetch("/api/zero-based/mappings", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, categoryId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      load(true);
    } catch {
      setData(previous);
      setAssignError("Couldn't save that category — try again.");
    } finally {
      setAssigning(null);
    }
  }

  if (failed) {
    return (
      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your budget right now.{" "}
          <button type="button" onClick={() => load(false)} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
            Try again
          </button>
        </p>
      </section>
    );
  }

  if (!data) {
    return (
      <section
        className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6"
        role="status"
        aria-label="Loading your budget"
      >
        <div className="flex items-center gap-5 mb-6">
          <div className="h-24 w-24 rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-40 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
            <div className="h-3 w-56 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
          </div>
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      </section>
    );
  }

  // Completed setup but the category table is empty (Gap 7) — the summary
  // route logs the integrity hit; here we show "finish your setup" instead
  // of an all-zero budget that looks broken.
  if (data.categories.length === 0) {
    return <SetupIncompleteSection reason="missing_data" continueHref="/app/onboarding/zero-based" />;
  }

  const expected = data.monthlyIncomeCents ?? data.incomeAssignedCents;
  const incomePct = expected > 0 ? Math.min(100, Math.round((data.incomeReceivedCents / expected) * 100)) : 0;
  const R = 42;
  const C = 2 * Math.PI * R;

  const groups = new Map<string, typeof data.categories>();
  for (const c of data.categories) {
    const list = groups.get(c.group) ?? [];
    list.push(c);
    groups.set(c.group, list);
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      {/* Income progress ring */}
      <div className="flex items-center gap-5 mb-6">
        <svg viewBox="0 0 100 100" className="h-24 w-24 shrink-0" role="img" aria-label={`Income received ${fmtCentsRound(data.incomeReceivedCents)} of ${fmtCentsRound(expected)} expected`}>
          <circle cx="50" cy="50" r={R} fill="none" strokeWidth="10" className="stroke-stone-200 dark:stroke-ink-700" />
          <circle
            cx="50" cy="50" r={R} fill="none" strokeWidth="10" strokeLinecap="round"
            className="stroke-emerald-500"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - incomePct / 100)}
            transform="rotate(-90 50 50)"
          />
          <text x="50" y="55" textAnchor="middle" className="fill-current text-brand-black dark:text-ink-50" fontSize="20" fontWeight="700">
            {incomePct}%
          </text>
        </svg>
        <div>
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Income this month</h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
            <strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(data.incomeReceivedCents)}</strong> received
            of {fmtCentsRound(expected)} expected · every dollar assigned across {data.categories.length} categories
          </p>
        </div>
      </div>

      {/* Category list, grouped */}
      <div className="space-y-5">
        {[...groups.entries()].map(([group, cats]) => (
          <div key={group}>
            <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">{group}</p>
            <ul className="space-y-2.5">
              {cats.map((c) => {
                const pct = c.budgetCents > 0 ? Math.min(100, Math.round((c.spentCents / c.budgetCents) * 100)) : 0;
                return (
                  <li key={c.id}>
                    <div className="flex items-center justify-between text-sm mb-1">
                      <span className="text-brand-black dark:text-ink-50 truncate">{c.name}</span>
                      <span className="text-xs text-gray-500 dark:text-ink-50/65">
                        <strong className={c.remainingCents < 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}>
                          {fmtCentsRound(c.spentCents)}
                        </strong>{" "}
                        of {fmtCentsRound(c.budgetCents)}
                        {" · "}
                        {c.remainingCents >= 0
                          ? `${fmtCentsRound(c.remainingCents)} left`
                          : `${fmtCentsRound(Math.abs(c.remainingCents))} over`}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden">
                      <div className={`h-full ${barColor(c.spentCents, c.budgetCents)}`} style={{ width: `${Math.max(2, pct)}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      {/* Unmapped transactions */}
      {data.unmapped.length > 0 && (
        <div className="mt-6 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Needs a category ({data.unmapped.length})
          </p>
          {assignError && (
            <p className="text-xs text-rose-600 dark:text-rose-400 mb-2" role="alert">{assignError}</p>
          )}
          <ul className="space-y-2">
            {data.unmapped.slice(0, 8).map((t) => (
              <li key={t.id} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 truncate text-brand-black dark:text-ink-50">
                  {t.merchant}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {t.date}</span>
                </span>
                <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(t.amountCents)}</span>
                <label className="sr-only" htmlFor={`zb-assign-${t.id}`}>Category for {t.merchant}</label>
                <select
                  id={`zb-assign-${t.id}`}
                  defaultValue=""
                  disabled={assigning === t.id}
                  onChange={(e) => void assign(t.id, e.target.value)}
                  className="w-40 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-xs text-brand-black dark:text-ink-50 dark:bg-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px]"
                >
                  <option value="" disabled>Pick a category…</option>
                  {data.categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
