"use client";

/**
 * Pay Yourself First dashboard view — rendered on /app when the user's
 * budget method is pay_yourself_first with a completed setup. The simplest
 * dashboard in the system, by design: one number that matters (available to
 * spend), the savings-transfer status, and a plain transaction feed with NO
 * category metadata — the simplicity is the method (CLAUDE.md rule).
 *
 * Transfer status copy is best-effort framing (CLAUDE.md rule): 'untrackable'
 * (no savings account connected) reads "status unknown", and 'not_detected'
 * reads "not recorded yet" — never "not done"; the client may save to an
 * unconnected account.
 *
 * The 60-day upgrade prompt (dismissible, once) is the on-ramp thesis —
 * don't remove without discussion.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { fmtCentsRound } from "@/lib/format";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import type { PayYourselfFirstSummaryResponse } from "@/schemas/api/responses";

/** Progress fill vs available: green < 80%, amber 80–100%, coral over. */
function progressColor(spent: number, available: number): string {
  if (available <= 0) return "bg-stone-300 dark:bg-ink-700";
  const ratio = spent / available;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

function fmtFeedDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", timeZone: "UTC",
  });
}

export default function PayYourselfFirstDashboard() {
  const [data, setData] = useState<PayYourselfFirstSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [flagging, setFlagging] = useState<string | null>(null);
  const [promptHidden, setPromptHidden] = useState(false);

  const load = useCallback(() => {
    fetch("/api/pay-yourself-first/summary")
      .then((r) => (r.ok ? (r.json() as Promise<PayYourselfFirstSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(); }, [load]);

  // Inline target edits (BudgetTargetsSection below this dashboard on
  // /app/budget) broadcast a saved event — refetch so the numbers reconcile.
  useTargetsSavedListener(load);

  async function toggleFlag(transactionId: string, flagged: boolean) {
    setFlagging(transactionId);
    try {
      const res = await fetch("/api/pay-yourself-first/flag", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, flagged }),
      });
      if (res.ok) {
        // Optimistic local update — no refetch needed for a boolean toggle.
        setData((prev) => prev && {
          ...prev,
          flaggedCount: prev.flaggedCount + (flagged ? 1 : -1),
          transactions: prev.transactions.map((t) =>
            t.id === transactionId ? { ...t, flagged } : t,
          ),
        });
      }
    } finally {
      setFlagging(null);
    }
  }

  async function dismissUpgradePrompt() {
    setPromptHidden(true);
    await fetch("/api/pay-yourself-first/upgrade-prompt/dismiss", { method: "POST" }).catch(() => {});
  }

  if (failed) {
    return (
      <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your plan right now.{" "}
          <button type="button" onClick={load} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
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
        aria-label="Loading your plan"
      >
        <div className="flex flex-col items-center mb-6">
          <div className="h-4 w-48 rounded bg-stone-100 dark:bg-ink-700 animate-pulse mb-3" />
          <div className="h-10 w-36 rounded bg-stone-100 dark:bg-ink-700 animate-pulse mb-4" />
          <div className="h-3 w-full rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse" />
        </div>
        <div className="h-20 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse mb-6" style={{ animationDelay: "80ms" }} />
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${(i + 2) * 80}ms` }} />
          ))}
        </div>
      </section>
    );
  }

  const { availableToSpendCents: available, spentCents, remainingCents } = data;
  const pct = available > 0 ? Math.min(100, Math.round((spentCents / available) * 100)) : 0;

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      {/* ── Top: the number that matters ── */}
      <div className="text-center mb-6">
        <p className="text-[11px] font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65 mb-1">
          Available to spend this month
        </p>
        <p className="text-4xl font-bold text-brand-black dark:text-ink-50 tabular-nums mb-4">
          {fmtCentsRound(available)}
        </p>
        <div
          className="h-3 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden"
          role="img"
          aria-label={`Spent ${fmtCentsRound(spentCents)} of ${fmtCentsRound(available)} available`}
        >
          <div className={`h-full ${progressColor(spentCents, available)}`} style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
        <div className="flex items-center justify-between mt-2 text-sm tabular-nums">
          <span className="text-gray-500 dark:text-ink-50/65">
            Spent so far: <strong className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(spentCents)}</strong>
          </span>
          <span className={remainingCents < 0 ? "text-rose-600 dark:text-rose-400 font-semibold" : "text-gray-500 dark:text-ink-50/65"}>
            {remainingCents >= 0
              ? <>Remaining: <strong className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(remainingCents)}</strong></>
              : <>Over by {fmtCentsRound(Math.abs(remainingCents))}</>}
          </span>
        </div>
      </div>

      {/* ── Middle: savings status ── */}
      <div className="rounded-xl bg-off-white dark:bg-ink-750 p-4 mb-6">
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">
          Savings this month
        </p>
        <p className="text-sm font-bold text-brand-black dark:text-ink-50 tabular-nums mb-1">
          {fmtCentsRound(data.savingsTargetCents)} target
        </p>
        {data.transferStatus === "detected" && (
          <p className="text-sm text-emerald-700 dark:text-emerald-400">
            ✓ Transfer recorded — {data.transferDetectedAmountCents !== null ? fmtCentsRound(data.transferDetectedAmountCents) : fmtCentsRound(data.savingsTargetCents)}
            {data.transferDetectedDate ? ` on ${fmtFeedDate(data.transferDetectedDate)}` : ""}
          </p>
        )}
        {data.transferStatus === "not_detected" && (
          <p className="text-sm text-gray-600 dark:text-ink-50/80">
            Transfer not recorded yet
            {new Date().getUTCDate() >= 7 && (
              <span className="block text-xs text-amber-700 dark:text-brand-gold-light mt-0.5">
                A gentle reminder: payday savings work best when the transfer goes out first.
              </span>
            )}
          </p>
        )}
        {data.transferStatus === "untrackable" && (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Transfer status unknown — connect a savings account to track this.
          </p>
        )}
      </div>

      {/* ── 60-day upgrade prompt (dismissible, once) ── */}
      {data.upgradePrompt.eligible && !promptHidden && (
        <div className="rounded-xl border border-brand-green/25 dark:border-emerald-400/25 bg-brand-green/5 dark:bg-emerald-400/5 p-4 mb-6">
          <p className="text-sm text-brand-black dark:text-ink-50 leading-relaxed mb-3">
            You&apos;ve been saving consistently for 2 months — nice work. Ready to see where the
            rest of your money goes?{" "}
            {data.upgradePrompt.hasCoach
              ? "Your coach can help you move to a more detailed method when you're ready."
              : "A more detailed method can show you, when you're ready."}
          </p>
          <div className="flex items-center gap-3">
            {data.upgradePrompt.hasCoach ? (
              <Link
                href="/app/coach"
                className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:opacity-90 min-h-[36px] inline-flex items-center"
              >
                Ask my coach
              </Link>
            ) : (
              <Link
                href="/app/settings/budget-method"
                className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-xs font-semibold hover:opacity-90 min-h-[36px] inline-flex items-center"
              >
                Explore other methods
              </Link>
            )}
            <button
              type="button"
              onClick={() => void dismissUpgradePrompt()}
              className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 min-h-[36px] px-2"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* ── Bottom: recent transactions (no categories — by design) ── */}
      <div>
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
          Recent transactions
        </p>
        {data.transactions.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">No spending yet this month.</p>
        ) : (
          <ul className="space-y-2">
            {data.transactions.map((t) => (
              <li key={t.id} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 truncate text-brand-black dark:text-ink-50">
                  {t.merchant}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {fmtFeedDate(t.date)}</span>
                </span>
                <span className="font-semibold text-brand-black dark:text-ink-50 tabular-nums">{fmtCentsRound(t.amountCents)}</span>
                <button
                  type="button"
                  onClick={() => void toggleFlag(t.id, !t.flagged)}
                  disabled={flagging === t.id}
                  aria-pressed={t.flagged}
                  title={t.flagged ? "Flagged for your coach — click to remove" : "Flag this to discuss with your coach"}
                  className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold min-h-[32px] transition-colors disabled:opacity-50 ${
                    t.flagged
                      ? "bg-amber-100 text-amber-800 dark:bg-ink-750 dark:text-brand-gold-light"
                      : "bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50"
                  }`}
                >
                  {t.flagged ? "⚑ Flagged" : "Flag for review"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
