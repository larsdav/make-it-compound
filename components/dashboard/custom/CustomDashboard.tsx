"use client";

/**
 * Custom-method dashboard view — rendered on /app when the user's budget
 * method is custom with a completed setup. Method-specific UI lives under
 * components/dashboard/custom/ (one folder per method — CLAUDE.md rule).
 *
 * Self-fetches GET /api/custom/summary, which also runs the lazy Workers-AI
 * bucket-mapping pass over unmapped current-month transactions — that can
 * take a couple seconds, so it stays off the RSC hot path behind this
 * skeleton. Layout adapts to the coach's bucket count: 2–3 buckets render
 * side-by-side cards, 4–6 a grid, 7+ a compact list. Each transaction row
 * shows its bucket as a colored pill; picking a different value reassigns it
 * (manual always wins over AI).
 */

import { useCallback, useEffect, useState } from "react";
import { fmtCentsRound } from "@/lib/format";
import PickerOptions from "@/components/app/PickerOptions";
import { recordRecentPick } from "@/lib/ui/category-sort";
import TemplateUnavailable from "@/components/errors/TemplateUnavailable";
import BucketTransactionsSheet from "@/components/budget/BucketTransactionsSheet";
import Alert from "@/components/ui/Alert";
import { MethodDashboardCard, MethodBadge, FeedFooter, collapseFeed } from "@/components/dashboard/MethodDashboardCard";
import type { CustomColorRampWire, CustomSummaryResponse } from "@/schemas/api/responses";

/** Design-system ramp → Tailwind families (matches the coach builder). */
const RAMP: Record<CustomColorRampWire, { dot: string; bar: string; chip: string }> = {
  teal:   { dot: "bg-teal-500",    bar: "bg-teal-500",    chip: "bg-teal-100 text-teal-700" },
  amber:  { dot: "bg-amber-500",   bar: "bg-amber-500",   chip: "bg-amber-100 text-amber-700" },
  coral:  { dot: "bg-rose-400",    bar: "bg-rose-400",    chip: "bg-rose-100 text-rose-700" },
  purple: { dot: "bg-purple-500",  bar: "bg-purple-500",  chip: "bg-purple-100 text-purple-700" },
  pink:   { dot: "bg-pink-500",    bar: "bg-pink-500",    chip: "bg-pink-100 text-pink-700" },
  blue:   { dot: "bg-sky-500",     bar: "bg-sky-500",     chip: "bg-sky-100 text-sky-700" },
  green:  { dot: "bg-emerald-500", bar: "bg-emerald-500", chip: "bg-emerald-100 text-emerald-700" },
  gray:   { dot: "bg-stone-400",   bar: "bg-stone-400",   chip: "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80" },
};

type BucketRow = CustomSummaryResponse["buckets"][number];

function BucketCard({ b, compact, onDrill }: { b: BucketRow; compact: boolean; onDrill: (b: BucketRow) => void }) {
  const pct = b.targetCents !== null && b.targetCents > 0
    ? Math.min(100, Math.round((b.actualCents / b.targetCents) * 100))
    : null;
  const over = b.targetCents !== null && b.actualCents > b.targetCents;
  return (
    <button
      type="button"
      onClick={() => onDrill(b)}
      aria-label={`See transactions in ${b.name}`}
      className={`w-full text-left rounded-xl border border-stone-200 dark:border-white/5 transition-colors hover:border-stone-300 dark:hover:border-white/15 ${compact ? "p-3" : "p-4"}`}
    >
      <p className="text-sm font-bold text-brand-black dark:text-ink-50 flex items-center gap-2 min-w-0">
        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${RAMP[b.colorRamp].dot}`} aria-hidden />
        <span className="truncate">{b.name}</span>
        {b.archived && (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-stone-100 text-gray-500 dark:bg-ink-750 dark:text-ink-50/65">
            Archived bucket
          </span>
        )}
      </p>
      <p className={`font-bold text-brand-black dark:text-ink-50 ${compact ? "text-sm mt-0.5" : "text-lg mt-1"}`}>
        <span className={over ? "text-rose-600 dark:text-rose-400" : undefined}>{fmtCentsRound(b.actualCents)}</span>
        <span className="text-xs font-normal text-gray-500 dark:text-ink-50/65">
          {b.targetCents !== null ? ` of ${fmtCentsRound(b.targetCents)}` : " · no target"}
        </span>
      </p>
      {/* Progress toward the target */}
      <div
        className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden mt-2"
        role="img"
        aria-label={`${b.name}: ${fmtCentsRound(b.actualCents)} spent${b.targetCents !== null ? ` of ${fmtCentsRound(b.targetCents)} target` : ""}`}
      >
        <div
          className={`h-full ${over ? "bg-rose-500" : RAMP[b.colorRamp].bar}`}
          style={{ width: pct !== null ? `${Math.max(pct, b.actualCents > 0 ? 4 : 0)}%` : b.actualCents > 0 ? "100%" : "0%" }}
        />
      </div>
      <p className="text-[11px] text-gray-400 dark:text-ink-50/45 mt-1.5">
        {b.txnCount} transaction{b.txnCount === 1 ? "" : "s"}
      </p>
    </button>
  );
}

export default function CustomDashboard() {
  const [data, setData] = useState<CustomSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  // 404 from the summary = the client's custom setup/snapshot is gone even
  // though their method is custom (Gap 7) — a coach-side problem the client
  // can't retry their way out of, so it gets the contact-your-coach state
  // instead of the transient-failure card. The server logs the integrity hit.
  const [setupMissing, setSetupMissing] = useState(false);
  const [feedExpanded, setFeedExpanded] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: string; name: string; spent: number } | null>(null);

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/custom/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => {
        if (r.status === 404) { setSetupMissing(true); return null; }
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<CustomSummaryResponse>;
      })
      .then((d) => { if (d) { setData(d); setFailed(false); } })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  async function assign(transactionId: string, bucketId: string) {
    if (!bucketId || !data) return;
    const txn = data.transactions.find((t) => t.id === transactionId);
    if (!txn || txn.bucketId === bucketId) return;
    // Optimistic: flip the pill + move the amount between buckets
    // immediately; the post-success reload reconciles with server truth and
    // a failure restores the snapshot (2026-06-12 audit — Gap 14 §4.1).
    const previous = data;
    setAssignError(null);
    setAssigning(transactionId);
    setData({
      ...data,
      buckets: data.buckets.map((b) => {
        if (b.bucketId === txn.bucketId) {
          return { ...b, actualCents: b.actualCents - txn.amountCents, txnCount: b.txnCount - 1 };
        }
        if (b.bucketId === bucketId) {
          return { ...b, actualCents: b.actualCents + txn.amountCents, txnCount: b.txnCount + 1 };
        }
        return b;
      }),
      transactions: data.transactions.map((t) =>
        t.id === transactionId ? { ...t, bucketId, source: "manual" as const } : t,
      ),
    });
    try {
      const res = await fetch("/api/custom/mappings", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, bucketId }),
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

  if (setupMissing) {
    return <TemplateUnavailable reason="dashboard" />;
  }

  if (failed) {
    return (
      <MethodDashboardCard>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your budget right now.{" "}
          <button type="button" onClick={() => load(false)} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
            Try again
          </button>
        </p>
      </MethodDashboardCard>
    );
  }

  if (!data) {
    return (
      <MethodDashboardCard role="status" aria-label="Loading your budget">
        <div className="h-4 w-44 rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse mb-5" />
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-6">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      </MethodDashboardCard>
    );
  }

  const visible = data.buckets.filter((b) => !b.archived || b.actualCents > 0);
  const n = visible.filter((b) => !b.archived).length;
  // 2–3 side-by-side · 4–6 grid · 7+ compact list.
  const layoutCls = n <= 3
    ? "grid sm:grid-cols-3 gap-3"
    : n <= 6
      ? "grid sm:grid-cols-2 lg:grid-cols-3 gap-3"
      : "grid gap-2";
  const assignable = data.buckets.filter((b) => !b.archived);
  const bucketById = new Map(data.buckets.map((b) => [b.bucketId, b]));

  return (
    <MethodDashboardCard>
      <MethodBadge>Custom</MethodBadge>
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">{data.templateName}</h2>
        {data.unallocatedCents !== null && data.unallocatedCents > 0 && (
          <span className="text-xs text-gray-500 dark:text-ink-50/65">
            Unallocated: <strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(data.unallocatedCents)}</strong>/mo
          </span>
        )}
      </div>

      {/* Coach-template divergence (Gap 11) — informational only: the
          snapshot keeps working; never block the dashboard on staleness. */}
      {(data.staleBucketCount ?? 0) > 0 && (
        <Alert variant="warning" className="mb-4">
          Your coach has updated their budget template since your setup. Your buckets
          still work as-is — ask your coach about moving to the latest version when
          you next talk.
        </Alert>
      )}

      {/* Bucket cards (layout adapts to bucket count) */}
      <div className={`${layoutCls} mb-6`}>
        {visible.map((b) => (
          <BucketCard
            key={b.bucketId}
            b={b}
            compact={n > 6}
            onDrill={(bk) => setDrill({ id: bk.bucketId, name: bk.name, spent: bk.actualCents })}
          />
        ))}
      </div>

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
            {collapseFeed(data.transactions, feedExpanded).map((t) => {
              const bucket = t.bucketId ? bucketById.get(t.bucketId) : null;
              return (
                <li key={t.id} className="flex items-center gap-3 text-sm">
                  <span className="flex-1 min-w-0 truncate text-brand-black dark:text-ink-50">
                    {t.merchant}
                    <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {t.date}</span>
                    {(t.source === "ai" || t.source === "override-recat") && (
                      <span className="text-[10px] text-gray-400 dark:text-ink-50/45 ml-1" title="Sorted automatically — change it if it's wrong">auto</span>
                    )}
                  </span>
                  <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(t.amountCents)}</span>
                  <label className="sr-only" htmlFor={`custom-bucket-${t.id}`}>Bucket for {t.merchant}</label>
                  <select
                    id={`custom-bucket-${t.id}`}
                    value={t.bucketId ?? ""}
                    disabled={assigning === t.id}
                    onChange={(e) => {
                      if (e.target.value) recordRecentPick("custom-buckets", e.target.value);
                      void assign(t.id, e.target.value);
                    }}
                    className={`w-40 px-2 py-1.5 rounded-full text-xs font-semibold border-0 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px] appearance-auto ${
                      bucket ? RAMP[bucket.colorRamp].chip : "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80"
                    }`}
                  >
                    <option value="" disabled>Pick a bucket…</option>
                    <PickerOptions
                      items={assignable.map((b) => ({ id: b.bucketId, name: b.name }))}
                      kind="custom-buckets"
                      allLabel="All buckets"
                    />
                    {bucket?.archived && (
                      <option value={bucket.bucketId}>{bucket.name} (archived)</option>
                    )}
                  </select>
                </li>
              );
            })}
          </ul>
        )}
        {data.transactions.length > 0 && (
          <FeedFooter
            total={data.transactions.length}
            shownCount={collapseFeed(data.transactions, feedExpanded).length}
            expanded={feedExpanded}
            onToggle={() => setFeedExpanded((e) => !e)}
          />
        )}
      </div>

      <BucketTransactionsSheet
        bucketId={drill?.id ?? null}
        fallbackName={drill?.name}
        fallbackSpentCents={drill?.spent}
        onClose={() => setDrill(null)}
      />
    </MethodDashboardCard>
  );
}
