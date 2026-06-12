"use client";

/**
 * 50/30/20 dashboard view — rendered on /app when the user's budget method
 * is fifty_thirty_twenty with a completed setup. Method-specific UI lives
 * under components/dashboard/fifty-thirty-twenty/ (one folder per method —
 * CLAUDE.md rule; don't fold method logic into shared components).
 *
 * Self-fetches GET /api/fifty-thirty-twenty/summary, which also runs the
 * lazy Workers-AI bucket-mapping pass over unmapped current-month
 * transactions — that can take a couple seconds, so it stays off the RSC hot
 * path behind this skeleton. Each transaction row shows its bucket as a
 * colored pill; picking a different pill value reassigns the bucket
 * (manual always wins over AI).
 */

import { useCallback, useEffect, useState } from "react";
import { fmtCentsRound } from "@/lib/format";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import type { FiftyThirtyTwentyBucketWire, FiftyThirtyTwentySummaryResponse } from "@/schemas/api/responses";

type Bucket = FiftyThirtyTwentyBucketWire;
const BUCKETS: readonly Bucket[] = ["needs", "wants", "savings"];

const BUCKET_LABEL: Record<Bucket, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings & debt",
};

/** Distribution-bar fills — bucket identity colors (not status colors). */
const BUCKET_BAR: Record<Bucket, string> = {
  needs:   "bg-brand-green dark:bg-emerald-400",
  wants:   "bg-amber-500",
  savings: "bg-sky-500",
};

const PILL_STYLE: Record<Bucket, string> = {
  needs:   "bg-emerald-100 text-emerald-700",
  wants:   "bg-amber-100 text-amber-700",
  savings: "bg-sky-100 text-sky-700",
};

/** Status color vs target: green under 90%, amber 90–110%, coral over. */
function statusStroke(actualPct: number | null, targetPct: number): string {
  if (actualPct === null || targetPct <= 0) return "stroke-stone-300 dark:stroke-ink-700";
  const ratio = actualPct / targetPct;
  if (ratio > 1.1)  return "stroke-rose-500";
  if (ratio >= 0.9) return "stroke-amber-400";
  return "stroke-emerald-500";
}

function BucketRing({
  bucket,
  targetPct,
  targetCents,
  actualCents,
  actualPct,
}: {
  bucket: Bucket;
  targetPct: number;
  targetCents: number | null;
  actualCents: number;
  actualPct: number | null;
}) {
  const R = 42;
  const C = 2 * Math.PI * R;
  // Inner fill = progress toward the bucket's target (capped at full).
  const fill = targetCents !== null && targetCents > 0
    ? Math.min(1, actualCents / targetCents)
    : 0;
  return (
    <div className="flex flex-col items-center flex-1 min-w-0">
      <svg
        viewBox="0 0 100 100"
        className="h-24 w-24 sm:h-28 sm:w-28"
        role="img"
        aria-label={`${BUCKET_LABEL[bucket]}: ${fmtCentsRound(actualCents)} spent${targetCents !== null ? ` of ${fmtCentsRound(targetCents)} target` : ""}${actualPct !== null ? ` (${actualPct}% of income vs ${targetPct}% target)` : ""}`}
      >
        {/* Outer ring = the target, always full. */}
        <circle cx="50" cy="50" r={R} fill="none" strokeWidth="10" className="stroke-stone-200 dark:stroke-ink-700" />
        {/* Inner ring = actual progress toward the target. */}
        <circle
          cx="50" cy="50" r={R} fill="none" strokeWidth="10" strokeLinecap="round"
          className={statusStroke(actualPct, targetPct)}
          strokeDasharray={C}
          strokeDashoffset={C * (1 - fill)}
          transform="rotate(-90 50 50)"
        />
        <text x="50" y="48" textAnchor="middle" className="fill-current text-brand-black dark:text-ink-50" fontSize="14" fontWeight="700">
          {fmtCentsRound(actualCents)}
        </text>
        <text x="50" y="64" textAnchor="middle" className="fill-current text-gray-500 dark:text-ink-50/65" fontSize="10">
          {actualPct !== null ? `${actualPct}% of ${targetPct}%` : `target ${targetPct}%`}
        </text>
      </svg>
      <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 mt-1 truncate">
        {BUCKET_LABEL[bucket]}
        {targetCents !== null && <span className="font-normal"> · {fmtCentsRound(targetCents)}</span>}
      </span>
    </div>
  );
}

export default function FiftyThirtyTwentyDashboard() {
  const [data, setData] = useState<FiftyThirtyTwentySummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/fifty-thirty-twenty/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<FiftyThirtyTwentySummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  // Inline target edits (BudgetTargetsSection below this dashboard on
  // /app/budget) broadcast a saved event — refetch so the rings reconcile.
  useTargetsSavedListener(useCallback(() => load(true), [load]));

  async function assign(transactionId: string, bucketRaw: string) {
    if (!bucketRaw || !data) return;
    const bucket = bucketRaw as FiftyThirtyTwentySummaryResponse["buckets"][number]["bucket"];
    const txn = data.transactions.find((t) => t.id === transactionId);
    if (!txn || txn.bucket === bucket) return;
    // Optimistic: flip the pill + move the amount between bucket rings
    // immediately; the post-success reload reconciles with server truth and
    // a failure restores the snapshot (2026-06-12 audit — Gap 14 §4.1).
    const previous = data;
    const income = data.monthlyIncomeCents;
    setAssignError(null);
    setAssigning(transactionId);
    setData({
      ...data,
      buckets: data.buckets.map((b) => {
        let actual = b.actualCents;
        if (b.bucket === txn.bucket) actual -= txn.amountCents;
        if (b.bucket === bucket)     actual += txn.amountCents;
        if (actual === b.actualCents) return b;
        return { ...b, actualCents: actual, actualPct: income ? Math.round((actual / income) * 100) : b.actualPct };
      }),
      transactions: data.transactions.map((t) =>
        t.id === transactionId ? { ...t, bucket, source: "manual" as const } : t,
      ),
    });
    try {
      const res = await fetch("/api/fifty-thirty-twenty/mappings", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, bucket }),
      });
      if (!res.ok) throw new Error(String(res.status));
      load(true);
    } catch {
      setData(previous);
      setAssignError("Couldn't save that bucket — try again.");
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
        <div className="flex items-center justify-around mb-6">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-24 w-24 rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
        <div className="h-3 rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse mb-6" />
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      </section>
    );
  }

  const byBucket = new Map(data.buckets.map((b) => [b.bucket, b]));

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      {/* Three bucket rings */}
      <div className="flex items-start justify-around gap-2 mb-6">
        {BUCKETS.map((bucket) => {
          const b = byBucket.get(bucket);
          if (!b) return null;
          return (
            <BucketRing
              key={bucket}
              bucket={bucket}
              targetPct={b.targetPct}
              targetCents={b.targetCents}
              actualCents={b.actualCents}
              actualPct={b.actualPct}
            />
          );
        })}
      </div>

      {/* Actual distribution bar — "am I balanced?" at a glance */}
      {data.totalSpentCents > 0 && (
        <div className="mb-6">
          <div
            className="flex h-3 rounded-full overflow-hidden"
            role="img"
            aria-label={BUCKETS.map((bucket) => {
              const b = byBucket.get(bucket);
              return `${BUCKET_LABEL[bucket]} ${fmtCentsRound(b?.actualCents ?? 0)}`;
            }).join(", ")}
          >
            {BUCKETS.map((bucket) => {
              const b = byBucket.get(bucket);
              const pct = b ? (b.actualCents / data.totalSpentCents) * 100 : 0;
              if (pct <= 0) return null;
              return (
                <div
                  key={bucket}
                  className={BUCKET_BAR[bucket]}
                  style={{ width: `${Math.max(2, Math.round(pct))}%` }}
                  title={`${BUCKET_LABEL[bucket]}: ${fmtCentsRound(b?.actualCents ?? 0)}`}
                />
              );
            })}
          </div>
          <div className="flex items-center gap-4 mt-2">
            {BUCKETS.map((bucket) => {
              const b = byBucket.get(bucket);
              const pct = b && data.totalSpentCents > 0 ? Math.round((b.actualCents / data.totalSpentCents) * 100) : 0;
              return (
                <span key={bucket} className="inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-ink-50/65">
                  <span className={`h-2 w-2 rounded-full ${BUCKET_BAR[bucket]}`} aria-hidden />
                  {BUCKET_LABEL[bucket]} {pct}%
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Recent transactions with bucket pills */}
      <div>
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
          Recent transactions
        </p>
        {assignError && (
          <p className="text-xs text-rose-600 dark:text-rose-400 mb-2" role="alert">{assignError}</p>
        )}
        {data.transactions.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">No spending yet this month.</p>
        ) : (
          <ul className="space-y-2">
            {data.transactions.map((t) => (
              <li key={t.id} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 truncate text-brand-black dark:text-ink-50">
                  {t.merchant}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {t.date}</span>
                  {t.source === "ai" && (
                    <span className="text-[10px] text-gray-400 dark:text-ink-50/45 ml-1" title="Sorted automatically — change it if it's wrong">auto</span>
                  )}
                </span>
                <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(t.amountCents)}</span>
                <label className="sr-only" htmlFor={`ftt-bucket-${t.id}`}>Bucket for {t.merchant}</label>
                <select
                  id={`ftt-bucket-${t.id}`}
                  value={t.bucket ?? ""}
                  disabled={assigning === t.id}
                  onChange={(e) => void assign(t.id, e.target.value)}
                  className={`w-36 px-2 py-1.5 rounded-full text-xs font-semibold border-0 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px] appearance-auto ${
                    t.bucket ? PILL_STYLE[t.bucket] : "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80"
                  }`}
                >
                  <option value="" disabled>Pick a bucket…</option>
                  {BUCKETS.map((b) => (
                    <option key={b} value={b}>{BUCKET_LABEL[b]}</option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
