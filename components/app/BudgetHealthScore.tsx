"use client";

/**
 * Circular health-score dial for the dashboard. Pulled out as its own
 * client component because the conic-gradient fill animates on mount and
 * the expand/collapse for the component breakdown is local state.
 *
 * No chart library — pure CSS conic-gradient. Color band thresholds match
 * narrativeBand() in lib/health-score.ts.
 */

import { brand, lightTokens } from "@/lib/brand";
import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/fetch-json";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";

interface Components {
  spendingVsBudget:    number;
  savingsRate:         number;
  categoryConsistency: number;
  engagement:          number;
}

interface Payload {
  score:         number | null;
  previousScore: number | null;
  delta:         number | null;
  narrative:     string | null;
  components:    Components | null;
  scoreDate:     string | null;
}

function colorForScore(score: number): string {
  if (score >= 80) return brand.pine;  // emerald-500
  if (score >= 60) return brand.gold;  // yellow-500
  if (score >= 40) return brand.goldDeep;  // orange-500
  return brand.danger;                    // rose-600
}

export function BudgetHealthScore({ initialData }: { initialData?: Payload }) {
  const [data, setData]       = useState<Payload | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    // Seeded server-side (score row exists with a persisted narrative) —
    // skip the client fetch. The fetch path remains for the cold case
    // (no score yet, or narrative not yet generated), which is the only
    // path that may spend the lazy AI narrative call.
    if (initialData) return;
    let cancelled = false;
    (async () => {
      try {
        // Let the browser honor the server's Cache-Control header
        // (private, max-age=600, stale-while-revalidate=21600). Score
        // updates weekly so re-fetching on every mount was wasteful.
        const res = await fetchJson<Payload>("/api/health-score/latest", { timeoutMs: 10_000, retries: 1 });
        if (!res.ok || !res.data) return;
        if (!cancelled) setData(res.data);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [initialData]);

  if (loading) {
    return (
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5 sm:p-6 h-full min-h-[200px] animate-pulse flex items-center gap-4 sm:gap-5">
        <div className="h-24 w-24 sm:h-28 sm:w-28 rounded-full bg-stone-200 dark:bg-ink-700 shrink-0" />
        <div className="flex-1 min-w-0 space-y-2">
          <div className="h-3 w-24 bg-stone-200 dark:bg-ink-700 rounded" />
          <div className="h-3 w-full bg-stone-200 dark:bg-ink-700 rounded" />
          <div className="h-3 w-4/5 bg-stone-200 dark:bg-ink-700 rounded" />
        </div>
      </div>
    );
  }

  // First-time user — gentle empty state with an on-demand compute. The
  // weekly cron runs Mondays at 09:00 UTC; this button lets users who
  // signed up after Monday morning (or whose first eligible week landed
  // mid-week) get a score without waiting until next Monday.
  if (!data || data.score === null) {
    return <EmptyStateWithCompute onComputed={() => window.location.reload()} />;
  }

  const { score, delta, narrative, components } = data;
  const color = colorForScore(score);
  const arcPct = (score / 100) * 360;

  return (
    <>
      <Card bordered className="p-5 sm:p-6 h-full flex flex-col">
        <div className="flex items-start gap-4 sm:gap-5 flex-1 min-h-0">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-label={`Health Score ${score} of 100 — tap to open breakdown`}
            className="relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-brand-green focus:ring-offset-2 dark:focus:ring-offset-ink-800"
          >
            <div
              className="h-24 w-24 sm:h-28 sm:w-28 rounded-full grid place-items-center transition-all duration-500"
              style={{
                background: `conic-gradient(${color} ${arcPct}deg, ${lightTokens.borderPrimary} ${arcPct}deg)`,
              }}
              role="progressbar"
              aria-label="Budget Health Score"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={score}
              aria-valuetext={`${score} out of 100`}
            >
              <div className="h-[72px] w-[72px] sm:h-20 sm:w-20 rounded-full bg-white dark:bg-ink-800 grid place-items-center">
                <div>
                  <p className="text-2xl sm:text-3xl font-bold text-brand-black dark:text-ink-50 leading-none">{score}</p>
                  <p className="text-[10px] text-gray-400 text-center uppercase tracking-wider mt-0.5">/ 100</p>
                </div>
              </div>
            </div>
          </button>

          <div className="flex-1 min-w-0 flex flex-col">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-1.5">
              <h2 className="text-xs sm:text-sm font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider">Health Score</h2>
              {delta !== null && delta !== 0 && (
                <span className={`text-[11px] sm:text-xs font-semibold ${delta > 0 ? "text-emerald-600" : "text-rose-600"}`}>
                  {delta > 0 ? "↑" : "↓"} {Math.abs(delta)} vs last week
                </span>
              )}
            </div>
            {narrative && (
              <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed line-clamp-3 flex-1">{narrative}</p>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2">
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="self-start text-xs font-semibold text-brand-green dark:text-brand-gold-light underline underline-offset-2 hover:opacity-100 opacity-80 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-current rounded transition-opacity"
              >
                Show more →
              </button>
              <Link
                href="/app/progress"
                className="self-start text-xs font-semibold text-gray-500 dark:text-ink-50/65 underline underline-offset-2 hover:text-brand-black dark:hover:text-ink-50 focus:outline-none focus:ring-2 focus:ring-current rounded transition-colors"
              >
                See full history →
              </Link>
            </div>
          </div>
        </div>
      </Card>

      {expanded && (
        <HealthScoreModal
          score={score}
          color={color}
          arcPct={arcPct}
          delta={delta}
          narrative={narrative}
          components={components}
          onClose={() => setExpanded(false)}
        />
      )}
    </>
  );
}

interface ModalProps {
  score:      number;
  color:      string;
  arcPct:     number;
  delta:      number | null;
  narrative:  string | null;
  components: Components | null;
  onClose:    () => void;
}

/**
 * Modal that holds the full narrative + the components breakdown. Matches
 * the InsightModal pattern from SpendingInsightCard: backdrop click and
 * Escape both close; body scroll locks while open. Mobile-first sizing:
 * full-bleed margins, scroll-y if narrative is long, large tap targets.
 */
function HealthScoreModal({ score, color, arcPct, delta, narrative, components, onClose }: ModalProps) {
  const trapRef = useFocusTrap(true, onClose);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="health-modal-title"
      className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        ref={trapRef}
        onClick={(e) => e.stopPropagation()}
        className="relative max-w-md w-full bg-white dark:bg-ink-800 rounded-t-3xl sm:rounded-2xl shadow-xl max-h-[90vh] overflow-y-auto"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 w-11 h-11 grid place-items-center text-gray-400 hover:text-gray-700 dark:hover:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green rounded-lg z-10"
        >
          <span aria-hidden="true" className="text-xl">✕</span>
        </button>

        <div className="p-6 sm:p-8">
          <h2 id="health-modal-title" className="text-xs sm:text-sm font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider mb-1">Budget Health Score</h2>
          {delta !== null && delta !== 0 && (
            <p className={`text-xs font-semibold mb-4 ${delta > 0 ? "text-emerald-600" : "text-rose-600"}`}>
              {delta > 0 ? "↑" : "↓"} {Math.abs(delta)} vs last week
            </p>
          )}

          {/* Bigger dial for the modal */}
          <div className="flex justify-center mb-6">
            <div
              className="h-32 w-32 rounded-full grid place-items-center"
              style={{ background: `conic-gradient(${color} ${arcPct}deg, ${lightTokens.borderPrimary} ${arcPct}deg)` }}
              role="img"
              aria-label={`${score} out of 100`}
            >
              <div className="h-24 w-24 rounded-full bg-white dark:bg-ink-800 grid place-items-center">
                <div>
                  <p className="text-4xl font-bold text-brand-black dark:text-ink-50 leading-none text-center">{score}</p>
                  <p className="text-[10px] text-gray-400 text-center uppercase tracking-wider mt-1">/ 100</p>
                </div>
              </div>
            </div>
          </div>

          {narrative && (
            <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed mb-6">{narrative}</p>
          )}

          {components && (
            <>
              <h3 className="text-xs font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider mb-3">Breakdown</h3>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 mb-2">
                {[
                  { label: "Spending vs. Budget",   value: components.spendingVsBudget },
                  { label: "Savings Rate",          value: components.savingsRate },
                  { label: "Category Consistency",  value: components.categoryConsistency },
                  { label: "Engagement",            value: components.engagement },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between py-1.5 border-b border-stone-100 dark:border-white/8 last:border-0 sm:border-0">
                    <dt className="text-xs text-gray-500 dark:text-ink-50/65">{row.label}</dt>
                    <dd className="text-sm font-semibold text-brand-black dark:text-ink-50">{row.value} / 25</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Empty-state card with a "Calculate now" button. Hits
 * POST /api/health-score/compute, then reloads to pull the new score
 * through the same `/api/health-score/latest` fetch the main component
 * uses on mount. Rate-limited server-side to 5/user/hour.
 */
function EmptyStateWithCompute({ onComputed }: { onComputed: () => void }) {
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function compute() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/health-score/compute", { method: "POST" });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setError(j.error ?? "Could not compute score");
        return;
      }
      onComputed();
    } catch {
      setError("Network error — try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card bordered className="p-5 sm:p-6 h-full min-h-[200px] flex flex-col items-center justify-center text-center">
      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider mb-1">Budget Health Score</h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4 max-w-xs">
        Your weekly score lands every Monday morning. Want it now? Calculate the current week on demand.
      </p>
      <Button
        type="button"
        variant="primary"
        size="sm"
        onClick={compute}
        disabled={busy}
        loading={busy}
      >
        {busy ? "Calculating…" : "Calculate now"}
      </Button>
      {error && (
        <p className="text-xs text-rose-600 dark:text-rose-400 mt-3" role="alert">{error}</p>
      )}
    </Card>
  );
}
