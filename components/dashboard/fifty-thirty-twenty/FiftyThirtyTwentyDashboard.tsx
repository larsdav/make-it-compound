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
 *
 * With `canEdit` (the /app/budget render, owner only — partners and the home
 * dashboard stay read-only) the rings carry an "Edit split" affordance
 * (sliders; must sum to exactly 100 — integers only, Sprint 3 rule) and a
 * "Manage categories" section appears below the transactions (per-line
 * bucket re-assignment / remove / add; clean-replace save — changes apply to
 * NEW transactions only). Edit state comes in as props from the server
 * render. This replaced the separate budget-targets editor section
 * (2026-06-12); the endpoints are unchanged.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import BucketTransactionsSheet from "@/components/budget/BucketTransactionsSheet";
import { MethodDashboardCard, MethodBadge, FeedFooter, collapseFeed } from "@/components/dashboard/MethodDashboardCard";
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

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

const saveButtonClass =
  "px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]";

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
  onDrill,
}: {
  bucket: Bucket;
  targetPct: number;
  targetCents: number | null;
  actualCents: number;
  actualPct: number | null;
  onDrill: (bucket: Bucket) => void;
}) {
  const R = 42;
  const C = 2 * Math.PI * R;
  // Inner fill = progress toward the bucket's target (capped at full).
  const fill = targetCents !== null && targetCents > 0
    ? Math.min(1, actualCents / targetCents)
    : 0;
  return (
    <button
      type="button"
      onClick={() => onDrill(bucket)}
      aria-label={`See transactions in ${BUCKET_LABEL[bucket]}`}
      className="flex flex-col items-center flex-1 min-w-0 rounded-xl p-1 transition-colors hover:bg-stone-50 dark:hover:bg-ink-750"
    >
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
    </button>
  );
}

interface CategoryDraft {
  id: string;
  bucket: Bucket;
  name: string;
}

export default function FiftyThirtyTwentyDashboard({
  canEdit = false,
  initialPercentages,
  initialCategories,
}: {
  canEdit?: boolean;
  /** Edit-state props (canEdit renders only) — from the server render. */
  initialPercentages?: { needs: number; wants: number; savings: number };
  initialCategories?: { id: string; bucket: Bucket; name: string; sortOrder: number }[];
}) {
  const [data, setData] = useState<FiftyThirtyTwentySummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: Bucket; name: string; spent: number } | null>(null);

  // Inline split editing (canEdit only).
  const [editingSplit, setEditingSplit] = useState(false);
  const [pcts, setPcts] = useState(initialPercentages ?? { needs: 50, wants: 30, savings: 20 });
  const [savingPcts, setSavingPcts] = useState(false);

  // Inline category management (canEdit only) — clean-replace save.
  const [showCategories, setShowCategories] = useState(false);
  const [feedExpanded, setFeedExpanded] = useState(false);
  const [categories, setCategories] = useState<CategoryDraft[]>(
    (initialCategories ?? [])
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => ({ id: c.id, bucket: c.bucket, name: c.name })),
  );
  const [newName, setNewName] = useState("");
  const [newBucket, setNewBucket] = useState<Bucket>("needs");
  const [savingCategories, setSavingCategories] = useState(false);

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/fifty-thirty-twenty/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<FiftyThirtyTwentySummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  // Income edits (the income card on /app/budget) broadcast a saved event —
  // refetch so the rings reconcile.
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

  const pctSum = pcts.needs + pcts.wants + pcts.savings;

  async function savePercentages() {
    if (pctSum !== 100) return;
    setSavingPcts(true);
    try {
      const res = await fetch("/api/settings/budget/fifty-thirty-twenty/percentages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ needsPct: pcts.needs, wantsPct: pcts.wants, savingsPct: pcts.savings }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your split. Please try again.");
        return;
      }
      toast.success("Percentage split updated");
      setEditingSplit(false);
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingPcts(false);
    }
  }

  async function saveCategories() {
    setSavingCategories(true);
    try {
      const res = await fetch("/api/settings/budget/fifty-thirty-twenty/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categories: categories.map((c, i) => ({ bucket: c.bucket, name: c.name, sortOrder: i })),
        }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your categories. Please try again.");
        return;
      }
      toast.success("Categories updated");
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingCategories(false);
    }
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
      </MethodDashboardCard>
    );
  }

  const byBucket = new Map(data.buckets.map((b) => [b.bucket, b]));

  return (
    <MethodDashboardCard>
      <MethodBadge>50/30/20</MethodBadge>
      {/* Edit-split affordance */}
      {canEdit && (
        <div className="flex justify-end mb-2">
          <button
            type="button"
            onClick={() => setEditingSplit((s) => !s)}
            aria-expanded={editingSplit}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[32px]"
          >
            {editingSplit ? "Close" : "Edit split"}
          </button>
        </div>
      )}

      {/* Inline percentage-split editor */}
      {canEdit && editingSplit && (
        <div className="mb-6 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
          <div className="space-y-4">
            {BUCKETS.map((key) => (
              <div key={key}>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor={`pct-${key}`} className="text-sm font-semibold text-brand-black dark:text-ink-50">
                    {BUCKET_LABEL[key]}
                  </label>
                  <p className="text-sm text-gray-500 dark:text-ink-50/65">
                    {pcts[key]}%
                    {data.monthlyIncomeCents !== null && (
                      <span className="ml-2 font-semibold text-brand-black dark:text-ink-50">
                        {fmtCentsRound(Math.round((data.monthlyIncomeCents * pcts[key]) / 100))}
                      </span>
                    )}
                  </p>
                </div>
                <input
                  id={`pct-${key}`}
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={pcts[key]}
                  onChange={(e) => setPcts((p) => ({ ...p, [key]: Number(e.target.value) }))}
                  className="w-full accent-brand-green dark:accent-mint"
                />
              </div>
            ))}
          </div>
          <div className="mt-4 pt-4 border-t border-stone-200/70 dark:border-white/8 flex items-center justify-between">
            <p className={`text-sm font-semibold ${pctSum === 100 ? "text-brand-green dark:text-mint" : "text-red-600 dark:text-red-400"}`}>
              Total: {pctSum}%{pctSum !== 100 && " — must add up to 100%"}
            </p>
            <button
              type="button"
              onClick={() => void savePercentages()}
              disabled={pctSum !== 100 || savingPcts}
              className={saveButtonClass}
            >
              {savingPcts ? "Saving…" : "Save split"}
            </button>
          </div>
        </div>
      )}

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
              onDrill={(bk) => setDrill({ id: bk, name: BUCKET_LABEL[bk], spent: b.actualCents })}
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
            {collapseFeed(data.transactions, feedExpanded).map((t) => (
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
        {data.transactions.length > 0 && (
          <FeedFooter
            total={data.transactions.length}
            shownCount={collapseFeed(data.transactions, feedExpanded).length}
            expanded={feedExpanded}
            onToggle={() => setFeedExpanded((e) => !e)}
          />
        )}
      </div>

      {/* Inline category management — clean-replace save; changes apply to
          NEW transactions only (past mappings keep their bucket). */}
      {canEdit && (
        <div className="mt-6 pt-4 border-t border-stone-100 dark:border-white/8">
          <button
            type="button"
            onClick={() => setShowCategories((s) => !s)}
            aria-expanded={showCategories}
            className="w-full flex items-center justify-between text-left min-h-[36px]"
          >
            <span>
              <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
                Manage categories
              </span>
              <span className="block text-xs text-gray-400 dark:text-ink-50/45 mt-0.5">
                {categories.length} categories across the three buckets — changes apply to new transactions
              </span>
            </span>
            <span aria-hidden className="text-gray-400 text-sm">{showCategories ? "▴" : "▾"}</span>
          </button>
          {showCategories && (
            <div className="mt-3">
              <div className="space-y-4">
                {BUCKETS.map((key) => (
                  <div key={key}>
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{BUCKET_LABEL[key]}</p>
                    <ul className="space-y-2">
                      {categories.filter((c) => c.bucket === key).map((c) => (
                        <li key={c.id} className="flex items-center gap-2">
                          <p className="flex-1 text-sm text-brand-black dark:text-ink-50">{c.name}</p>
                          <select
                            value={c.bucket}
                            onChange={(e) =>
                              setCategories((rows) =>
                                rows.map((r) =>
                                  r.id === c.id ? { ...r, bucket: e.target.value as Bucket } : r,
                                ),
                              )
                            }
                            aria-label={`Bucket for ${c.name}`}
                            className="px-2 py-1.5 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50"
                          >
                            {BUCKETS.map((b) => (
                              <option key={b} value={b}>{BUCKET_LABEL[b]}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setCategories((rows) => rows.filter((r) => r.id !== c.id))}
                            aria-label={`Remove ${c.name}`}
                            className="w-10 h-10 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                          >
                            ✕
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="New category name"
                  aria-label="New category name"
                  className={`${inputClass} flex-1 min-w-[10rem]`}
                />
                <select
                  value={newBucket}
                  onChange={(e) => setNewBucket(e.target.value as Bucket)}
                  aria-label="Bucket for the new category"
                  className="px-2 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50"
                >
                  {BUCKETS.map((b) => (
                    <option key={b} value={b}>{BUCKET_LABEL[b]}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const name = newName.trim();
                    if (!name) return;
                    setCategories((rows) => [...rows, { id: crypto.randomUUID(), bucket: newBucket, name }]);
                    setNewName("");
                  }}
                  className="px-3 py-2 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px]"
                >
                  + Add
                </button>
              </div>
              <div className="mt-4 flex justify-end">
                <button type="button" onClick={() => void saveCategories()} disabled={savingCategories} className={saveButtonClass}>
                  {savingCategories ? "Saving…" : "Save categories"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <BucketTransactionsSheet
        bucketId={drill?.id ?? null}
        fallbackName={drill?.name}
        fallbackSpentCents={drill?.spent}
        onClose={() => setDrill(null)}
      />
    </MethodDashboardCard>
  );
}
