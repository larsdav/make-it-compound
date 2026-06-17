"use client";

/**
 * Dashboard insight card. Polls `/api/insights/latest` on mount, displays
 * a single AI-generated paragraph (line-clamped to 4 lines), and lets the
 * user dismiss it for the current week. Dismissed state is server-side
 * (KV); no localStorage so the UX is consistent across devices.
 *
 * "Show more" pops a modal with the full insight — keeps the dashboard
 * grid tidy when AI returns a long paragraph.
 */

import { useEffect, useRef, useState } from "react";
import { fetchJson } from "@/lib/fetch-json";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import AIUnavailableCard from "@/components/errors/AIUnavailableCard";

type InsightType = "spending" | "savings" | "debt" | "wins" | "general";

interface Insight {
  insight:     string;
  insightType: InsightType;
  generatedAt: string;
  dismissed:   boolean;
  /** Method badge — name of the budget method the summary was framed with.
   *  Absent on pre-2026-06-12 cached payloads / users without a method. */
  methodName?: string | null;
}

const ACCENT: Record<InsightType, string> = {
  spending: "bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-900/40 dark:text-amber-200",
  savings:  "bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-900/50 dark:text-emerald-200",
  debt:     "bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/30 dark:border-rose-900/40 dark:text-rose-200",
  wins:     "bg-brand-green-light border-brand-green/20 text-brand-green",
  general:  "bg-stone-50 border-stone-200 text-brand-black",
};

const ICON: Record<InsightType, string> = {
  spending: "💸", savings: "🌱", debt: "🎯", wins: "🏆", general: "💡",
};

export function SpendingInsightCard({ initialData }: { initialData?: Insight }) {
  const [data, setData]       = useState<Insight | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError]     = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [isClamped, setIsClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    // Seeded server-side from the warm KV cache — skip the client fetch
    // entirely. The fetch path stays only for the cold (weekly cache-miss)
    // case, which is the sole path that may spend an AI call.
    if (initialData) return;
    let cancelled = false;
    (async () => {
      try {
        // GET is idempotent — bound it with a timeout (so a stalled server
        // can't pin the spinner) and one retry to absorb a transient blip.
        const res = await fetchJson<Insight>("/api/insights/latest", { timeoutMs: 10_000, retries: 1 });
        if (!res.ok || !res.data) throw new Error("fetch_failed");
        if (!cancelled) setData(res.data);
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [initialData]);

  // Detect whether the clamped paragraph is actually truncated.
  // ResizeObserver picks up font-load and viewport-resize changes; the
  // ref also reads on first paint after data arrives.
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const check = () => setIsClamped(el.scrollHeight - el.clientHeight > 2);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data]);

  async function dismiss() {
    if (!data) return;
    setData({ ...data, dismissed: true });
    await fetch("/api/insights/latest", { method: "DELETE" }).catch(() => undefined);
  }

  if (loading) {
    return (
      <div className="rounded-2xl border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-800 p-5 sm:p-6 animate-pulse h-full min-h-[200px]" aria-busy="true" aria-label="Loading insight">
        <div className="h-4 w-24 bg-stone-200 dark:bg-ink-700 rounded mb-3" />
        <div className="h-3 w-full bg-stone-200 dark:bg-ink-700 rounded mb-2" />
        <div className="h-3 w-4/5 bg-stone-200 dark:bg-ink-700 rounded" />
      </div>
    );
  }

  // Generation failed (Gap 7): quiet temporary state, retried automatically
  // on the next page load — distinct from the genuinely-empty first-sync case.
  if (error) {
    return <AIUnavailableCard variant="quiet" />;
  }

  if (!data) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 dark:border-white/5 bg-transparent p-5 sm:p-6 h-full min-h-[200px] flex items-center justify-center text-center">
        <p className="text-xs text-gray-500 dark:text-ink-50/65">Your first insight lands once your transactions sync.</p>
      </div>
    );
  }

  if (data.dismissed) {
    const now = new Date();
    const daysUntilFriday = (5 - now.getDay() + 7) % 7 || 7; // always at least 1 day ahead
    const nextFriday = new Date(now);
    nextFriday.setDate(now.getDate() + daysUntilFriday);
    const nextFridayLabel = nextFriday.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 dark:border-white/5 bg-transparent p-5 sm:p-6 h-full min-h-[200px] flex items-center justify-center text-center">
        <p className="text-xs text-gray-500 dark:text-ink-50/65">See your next insight Friday, {nextFridayLabel}.</p>
      </div>
    );
  }

  return (
    <>
      <article
        aria-labelledby="insight-heading"
        className={`relative rounded-2xl border p-5 sm:p-6 h-full overflow-hidden ${ACCENT[data.insightType]} dark:bg-ink-800 dark:border-white/5 dark:text-ink-50`}
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss this insight"
          className="absolute top-2 right-2 w-11 h-11 grid place-items-center text-base opacity-50 hover:opacity-100 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-current rounded-lg transition-opacity"
        >
          <span aria-hidden="true">✕</span>
        </button>
        <div className="flex items-start gap-3 sm:gap-4 pr-8 h-full">
          <span className="text-2xl sm:text-3xl shrink-0 leading-none" aria-hidden="true">{ICON[data.insightType]}</span>
          <div className="flex-1 min-w-0 flex flex-col">
            <div className="flex items-center gap-2 mb-1.5">
              <p id="insight-heading" className="text-[11px] sm:text-xs font-bold uppercase tracking-widest opacity-70">
                This week&apos;s insight
              </p>
              <span className="inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-black/8 dark:bg-white/10 opacity-60" title="Generated by Cloudflare Workers AI">
                <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-1 0v-1A.5.5 0 0 1 8 1zm4.243 2.757a.5.5 0 0 1 0 .707l-.707.707a.5.5 0 1 1-.707-.707l.707-.707a.5.5 0 0 1 .707 0zM13.5 8a.5.5 0 0 1-.5.5h-1a.5.5 0 0 1 0-1h1a.5.5 0 0 1 .5.5zM11.536 11.536a.5.5 0 0 1-.707 0l-.707-.707a.5.5 0 0 1 .707-.707l.707.707a.5.5 0 0 1 0 .707zM8 12a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-1 0v-1A.5.5 0 0 1 8 12zM4.464 11.536a.5.5 0 0 1 0-.707l.707-.707a.5.5 0 1 1 .707.707l-.707.707a.5.5 0 0 1-.707 0zM3 8a.5.5 0 0 1 .5-.5h1a.5.5 0 0 1 0 1h-1A.5.5 0 0 1 3 8zm1.464-3.536a.5.5 0 0 1 .707 0l.707.707A.5.5 1 1 1 6.17 5.88l-.707-.707a.5.5 0 0 1 0-.707zM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>
                AI
              </span>
            </div>
            <p ref={textRef} className="text-sm leading-relaxed line-clamp-4 flex-1">{data.insight}</p>
            {isClamped && (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="self-start mt-2 text-xs font-semibold underline underline-offset-2 opacity-80 hover:opacity-100 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-current rounded transition-opacity"
              >
                Show more →
              </button>
            )}
            <p className="mt-3 text-[10px] opacity-50 leading-snug">
              Observation only — not financial advice. Based on your transaction history.
              {data.methodName ? <> {" · "}Framed for your {data.methodName} budget</> : null}
              {" · "}Generated {new Date(data.generatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </p>
          </div>
        </div>
      </article>

      {expanded && (
        <InsightModal
          insight={data.insight}
          insightType={data.insightType}
          onClose={() => setExpanded(false)}
        />
      )}
    </>
  );
}

function InsightModal({
  insight, insightType, onClose,
}: {
  insight:     string;
  insightType: InsightType;
  onClose:     () => void;
}) {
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
      aria-labelledby="insight-modal-title"
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        ref={trapRef}
        onClick={(e) => e.stopPropagation()}
        className={`relative max-w-md w-full p-6 rounded-2xl shadow-xl ${ACCENT[insightType]} dark:bg-ink-800 dark:border dark:border-white/5 dark:text-ink-50`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-2 right-2 w-11 h-11 grid place-items-center text-base opacity-60 hover:opacity-100 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-current rounded-lg transition-opacity"
        >
          <span aria-hidden="true">✕</span>
        </button>
        <div className="flex items-start gap-4 pr-8">
          <span className="text-3xl shrink-0 leading-none" aria-hidden="true">{ICON[insightType]}</span>
          <div className="flex-1 min-w-0">
            <p id="insight-modal-title" className="text-xs font-bold uppercase tracking-widest opacity-70 mb-2">
              This week&apos;s insight
            </p>
            <p className="text-sm leading-relaxed whitespace-pre-line">{insight}</p>
            <p className="mt-4 text-[10px] opacity-50 leading-snug">
              Observation only — not financial advice. Based on your transaction history.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
