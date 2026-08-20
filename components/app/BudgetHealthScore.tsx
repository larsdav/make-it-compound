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

/** Mirror of ScoreExplanation (lib/health-score) — the persisted facts behind
 *  the number. Null for score rows written before 2026-07-13. */
interface Explanation {
  windowDays:     number;
  windowStart:    string;
  windowEnd:      string;
  basis:          "month_to_date" | "previous_month";
  spentCents:     number;
  budgetCents:    number;
  takeHomeCents:  number;
  pretaxCents:    number;
  savingsRatePct: number | null;
  topCategories:  Array<{ name: string; spentCents: number; budgetedCents: number }>;
  topTransactions: Array<{ date: string; label: string; amountCents: number; categoryName: string | null }>;
  method:         string | null;
  pyfTransferStatus?: "detected" | "partial" | "not_detected" | "untrackable";
  loggedIn:       boolean;
  manualAction:   boolean;
}

interface Payload {
  score:         number | null;
  previousScore: number | null;
  delta:         number | null;
  narrative:     string | null;
  components:    Components | null;
  explanation?:  Explanation | null;
  scoreDate:     string | null;
}

function dollars(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

function windowLabel(e: Explanation): string {
  const fmt = (iso: string) =>
    new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  // windowEnd is exclusive — the last covered day is the day before.
  const lastDay = new Date(new Date(e.windowEnd + "T00:00:00Z").getTime() - 86_400_000)
    .toISOString().slice(0, 10);
  if (e.basis === "previous_month") {
    const month = new Date(e.windowStart + "T00:00:00Z")
      .toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
    return `${month} (last month)`;
  }
  return `This month so far · ${fmt(e.windowStart)} – ${fmt(lastDay)}`;
}

function txnDate(iso: string): string {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** One plain-English line per factor, derived from the persisted facts. */
function factorDetails(e: Explanation): Record<keyof Components, string> {
  const period = e.basis === "month_to_date" ? "so far this month" : "last month";
  const budgetWord = e.method === "pay_yourself_first" ? "spending room" : "budget";
  const spending = e.budgetCents > 0
    ? (() => {
        const pct = Math.round(((e.spentCents - e.budgetCents) / e.budgetCents) * 100);
        if (pct <= 10) return `${dollars(e.spentCents)} spent of your ${dollars(e.budgetCents)} ${budgetWord} ${period} — on plan`;
        return `${dollars(e.spentCents)} spent vs your ${dollars(e.budgetCents)} ${budgetWord} ${period} (${pct}% over)`;
      })()
    : `No ${budgetWord} set for this period — scored neutral`;

  const savings = e.savingsRatePct === null
    ? "Income unknown — scored neutral"
    : e.savingsRatePct <= 0
      ? `Spending used up your full income ${period}${e.pretaxCents > 0 ? " (pre-tax saving kept this above zero)" : ""}`
      : `You kept ${e.savingsRatePct}% of income ${period} — 20%+ earns full marks`;

  let category: string;
  if (e.pyfTransferStatus) {
    category = e.pyfTransferStatus === "detected"
      ? "Your savings transfer landed this month — full marks"
      : "Savings transfer not spotted yet — scored neutral, never a penalty";
  } else {
    const judged = e.topCategories.filter((c) => c.budgetedCents > 0);
    if (judged.length === 0) {
      category = "No budgeted categories in your top spending — scored neutral";
    } else {
      const under = judged.filter((c) => c.spentCents <= c.budgetedCents).length;
      category = `${under} of your top ${judged.length} budgeted ${judged.length === 1 ? "category" : "categories"} stayed under budget`;
    }
  }

  const engagement = e.manualAction
    ? "You logged in and made updates this week — full marks"
    : e.loggedIn
      ? "You logged in this week"
      : "No visits this week — checking in earns these points";

  return { spendingVsBudget: spending, savingsRate: savings, categoryConsistency: category, engagement };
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

  const { score, delta, narrative, components, explanation } = data;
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
          explanation={explanation ?? null}
          onClose={() => setExpanded(false)}
        />
      )}
    </>
  );
}

interface ModalProps {
  score:       number;
  color:       string;
  arcPct:      number;
  delta:       number | null;
  narrative:   string | null;
  components:  Components | null;
  explanation: Explanation | null;
  onClose:     () => void;
}

/**
 * Modal that holds the full narrative + the components breakdown. Matches
 * the InsightModal pattern from SpendingInsightCard: backdrop click and
 * Escape both close; body scroll locks while open. Mobile-first sizing:
 * full-bleed margins, scroll-y if narrative is long, large tap targets.
 */
function HealthScoreModal({ score, color, arcPct, delta, narrative, components, explanation, onClose }: ModalProps) {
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
              <div className="flex items-baseline justify-between mb-3">
                <h3 className="text-xs font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider">Breakdown</h3>
                {explanation && (
                  <span className="text-[11px] text-gray-400 dark:text-ink-50/50">
                    {windowLabel(explanation)}
                  </span>
                )}
              </div>
              <dl className="space-y-3 mb-2">
                {(() => {
                  const details = explanation ? factorDetails(explanation) : null;
                  return ([
                    { key: "spendingVsBudget"    as const, label: "Spending vs. Budget" },
                    { key: "savingsRate"         as const, label: "Savings Rate" },
                    { key: "categoryConsistency" as const, label: explanation?.pyfTransferStatus ? "Savings Transfer" : "Category Consistency" },
                    { key: "engagement"          as const, label: "Engagement" },
                  ]).map((row) => (
                    <div key={row.key} className="py-1.5 border-b border-stone-100 dark:border-white/8 last:border-0">
                      <div className="flex items-center justify-between">
                        <dt className="text-xs font-medium text-gray-600 dark:text-ink-50/80">{row.label}</dt>
                        <dd className="text-sm font-semibold text-brand-black dark:text-ink-50">{components[row.key]} / 25</dd>
                      </div>
                      {details && (
                        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 pr-8">{details[row.key]}</p>
                      )}
                    </div>
                  ));
                })()}
              </dl>

              {explanation && explanation.topCategories.length > 0 && (
                <>
                  <h3 className="text-xs font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider mt-5 mb-2">
                    Biggest spending areas
                  </h3>
                  <ul className="space-y-1.5">
                    {explanation.topCategories.map((c) => (
                      <li key={c.name} className="flex items-center justify-between text-xs">
                        <span className="text-gray-600 dark:text-ink-50/80 truncate pr-3">{c.name}</span>
                        <span className="font-semibold text-brand-black dark:text-ink-50 shrink-0">
                          {dollars(c.spentCents)}
                          {c.budgetedCents > 0 && (
                            <span className="font-normal text-gray-400 dark:text-ink-50/50"> of {dollars(c.budgetedCents)}</span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {explanation && explanation.topTransactions.length > 0 && (
                <>
                  <h3 className="text-xs font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider mt-5 mb-2">
                    Largest purchases
                  </h3>
                  <ul className="space-y-1.5">
                    {explanation.topTransactions.map((t, i) => (
                      <li key={`${t.date}-${t.label}-${i}`} className="flex items-center justify-between text-xs gap-3">
                        <span className="min-w-0 flex-1">
                          <span className="text-gray-600 dark:text-ink-50/80 block truncate">{t.label}</span>
                          <span className="text-[11px] text-gray-400 dark:text-ink-50/50">
                            {txnDate(t.date)}{t.categoryName ? ` · ${t.categoryName}` : ""}
                          </span>
                        </span>
                        <span className="font-semibold text-brand-black dark:text-ink-50 shrink-0">
                          {dollars(t.amountCents)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <Link
                    href="/app/transactions"
                    className="inline-block mt-3 text-xs font-semibold text-brand-green dark:text-brand-gold-light underline underline-offset-2 opacity-80 hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-current rounded transition-opacity"
                  >
                    See all transactions →
                  </Link>
                </>
              )}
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
