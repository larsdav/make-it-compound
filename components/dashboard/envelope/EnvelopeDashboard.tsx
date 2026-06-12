"use client";

/**
 * Envelope dashboard view — rendered on /app when the user's resolved budget
 * method is envelope with a completed setup. Method-specific UI lives under
 * components/dashboard/envelope/ (one folder per method — CLAUDE.md rule).
 *
 * Self-fetches GET /api/envelope/summary, which is also the LAZY MONTH-ROLL
 * trigger (materializes the month's carry snapshots) and runs the lazy
 * Workers-AI mapping pass — both can take a moment, so they stay off the RSC
 * hot path behind this skeleton. Each envelope row shows the spend-down bar
 * against funded + carry, with a carry chip (green surplus / red deficit —
 * strict semantics, a negative carry follows you in).
 */

import { useCallback, useEffect, useState } from "react";
import { fmtCentsRound } from "@/lib/format";
import SetupIncompleteSection from "@/components/errors/SetupIncompleteSection";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import type { EnvelopeSummaryResponse } from "@/schemas/api/responses";

function barColor(spent: number, available: number): string {
  if (available <= 0) return "bg-rose-500";
  const ratio = spent / available;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

export default function EnvelopeDashboard() {
  const [data, setData] = useState<EnvelopeSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/envelope/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<EnvelopeSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  // Inline target edits (BudgetTargetsSection below this dashboard on
  // /app/budget) broadcast a saved event — refetch so the rows reconcile.
  useTargetsSavedListener(useCallback(() => load(true), [load]));

  async function assign(transactionId: string, envelopeId: string) {
    if (!envelopeId || !data) return;
    const txn = data.unmapped.find((t) => t.id === transactionId);
    if (!txn) return;
    // Optimistic: move the transaction into the envelope immediately; the
    // post-success reload reconciles with server truth and a failure
    // restores the snapshot (2026-06-12 audit — Gap 14 §4.1).
    const previous = data;
    setAssignError(null);
    setAssigning(transactionId);
    setData({
      ...data,
      unmapped: data.unmapped.filter((t) => t.id !== transactionId),
      envelopes: data.envelopes.map((e) =>
        e.id === envelopeId
          ? { ...e, spentCents: e.spentCents + txn.amountCents, remainingCents: e.remainingCents - txn.amountCents }
          : e,
      ),
    });
    try {
      const res = await fetch("/api/envelope/mappings", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, envelopeId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      load(true);
    } catch {
      setData(previous);
      setAssignError("Couldn't save that envelope — try again.");
    } finally {
      setAssigning(null);
    }
  }

  if (failed) {
    return (
      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your envelopes right now.{" "}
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
        aria-label="Loading your envelopes"
      >
        <div className="space-y-2 mb-6">
          <div className="h-4 w-44 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
          <div className="h-3 w-60 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      </section>
    );
  }

  // Completed setup but no envelopes (Gap 7) — show "finish your setup"
  // instead of an empty section that looks broken.
  if (data.envelopes.length === 0) {
    return <SetupIncompleteSection reason="missing_data" continueHref="/app/onboarding/envelope" />;
  }

  const totalAvailable = data.envelopes.reduce((s, e) => s + e.availableCents, 0);
  const totalRemaining = data.envelopes.reduce((s, e) => s + e.remainingCents, 0);

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      {/* Month rollup */}
      <div className="mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Your envelopes this month</h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
          <strong className={totalRemaining < 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}>
            {fmtCentsRound(totalRemaining)}
          </strong>{" "}
          left across {data.envelopes.length} envelopes · {fmtCentsRound(totalAvailable)} available
          ({fmtCentsRound(data.fundedTotalCents)} funded{totalAvailable !== data.fundedTotalCents ? " + carry" : ""})
        </p>
      </div>

      {/* Envelope rows */}
      <ul className="space-y-3">
        {data.envelopes.map((e) => {
          const pct = e.availableCents > 0 ? Math.min(100, Math.round((e.spentCents / e.availableCents) * 100)) : 100;
          return (
            <li key={e.id}>
              <div className="flex items-center justify-between text-sm mb-1">
                <span className="flex items-center gap-2 min-w-0">
                  <span className="text-brand-black dark:text-ink-50 truncate">{e.name}</span>
                  {e.carryInCents !== 0 && (
                    <span
                      className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
                        e.carryInCents > 0
                          ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-400"
                          : "bg-rose-100 text-rose-700 dark:bg-rose-400/15 dark:text-rose-400"
                      }`}
                      title={e.carryInCents > 0 ? "Carried in from last month" : "Overspent last month — carried in"}
                    >
                      {e.carryInCents > 0 ? "+" : "−"}{fmtCentsRound(Math.abs(e.carryInCents))} carried
                    </span>
                  )}
                </span>
                <span className="text-xs text-gray-500 dark:text-ink-50/65 shrink-0">
                  <strong className={e.remainingCents < 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}>
                    {fmtCentsRound(e.spentCents)}
                  </strong>{" "}
                  of {fmtCentsRound(e.availableCents)}
                  {" · "}
                  {e.remainingCents >= 0
                    ? `${fmtCentsRound(e.remainingCents)} left`
                    : `${fmtCentsRound(Math.abs(e.remainingCents))} over`}
                </span>
              </div>
              <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden">
                <div className={`h-full ${barColor(e.spentCents, e.availableCents)}`} style={{ width: `${Math.max(2, pct)}%` }} />
              </div>
            </li>
          );
        })}
      </ul>

      {/* Unmapped transactions */}
      {data.unmapped.length > 0 && (
        <div className="mt-6 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Needs an envelope ({data.unmapped.length})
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
                <label className="sr-only" htmlFor={`env-assign-${t.id}`}>Envelope for {t.merchant}</label>
                <select
                  id={`env-assign-${t.id}`}
                  defaultValue=""
                  disabled={assigning === t.id}
                  onChange={(e) => void assign(t.id, e.target.value)}
                  className="w-40 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-xs text-brand-black dark:text-ink-50 dark:bg-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px]"
                >
                  <option value="" disabled>Pick an envelope…</option>
                  {data.envelopes.map((e) => (
                    <option key={e.id} value={e.id}>{e.name}</option>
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
