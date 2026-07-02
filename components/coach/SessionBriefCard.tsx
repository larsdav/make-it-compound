"use client";

/**
 * Coach pre-session brief — renders at the top of /coach/clients/[id].
 *
 * Lazy-loads from /api/coach/clients/[clientId]/session-brief so the page
 * shell paints fast. Endpoint is 4-hour KV-cached so a coach paging
 * between clients gets sub-50ms responses after the first hit.
 *
 *   • Skeleton shimmer while pending.
 *   • Collapsible — defaults to expanded; coach can dismiss for the
 *     session via localStorage to keep the page light.
 *   • "Refresh" button hits the endpoint with ?refresh=1 to bypass cache.
 *   • Tooltips on every metric explaining what it is.
 */

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";

interface Brief {
  lastSessionDate:      string | null;
  daysSinceLastSession: number | null;
  budgetHealthScore:    number | null;
  budgetHealthDelta:    number | null;
  topInsight:           string;
  categoryAlerts:       Array<{ category: string; status: "over" | "under"; percentDiff: number }>;
  goalProgress:         Array<{ title: string; currentAmount: number; targetAmount: number; percentComplete: number }>;
  recentWins:           string[];
  suggestedTopics:      string[];
}

interface BriefPayload {
  generatedAt: string;
  fromCache:   boolean;
  brief:       Brief;
}

interface Props {
  clientId: string;
}

const COLLAPSE_KEY_PREFIX = "mic-session-brief-collapsed:";

// Subscribe to localStorage via useSyncExternalStore so SSR doesn't flash
// and so the lint rule against setState-in-effect is satisfied. Other
// tabs that mutate the same key trigger a re-render via the 'storage' event.
function subscribeLocalStorage(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}

function useLocalStorageCollapsed(clientId: string): [boolean, (next: boolean) => void] {
  const key = `${COLLAPSE_KEY_PREFIX}${clientId}`;
  const value = useSyncExternalStore(
    subscribeLocalStorage,
    () => { try { return localStorage.getItem(key) === "1"; } catch { return false; } },
    () => false, // SSR fallback — default to expanded.
  );
  const set = (next: boolean) => {
    try { localStorage.setItem(key, next ? "1" : "0"); } catch {}
    // Dispatch storage event so the subscriber re-reads in the same tab.
    try { window.dispatchEvent(new StorageEvent("storage", { key })); } catch {}
  };
  return [value, set];
}

export default function SessionBriefCard({ clientId }: Props) {
  const [data, setData] = useState<BriefPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [collapsed, setCollapsed] = useLocalStorageCollapsed(clientId);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/coach/clients/${clientId}/session-brief`, { cache: "no-store" });
        if (!r.ok) {
          if (!cancelled) setError(r.status === 404 ? "Client not found" : "Could not load brief");
          return;
        }
        const json = (await r.json()) as BriefPayload;
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setError("Could not load brief");
      }
    })();
    return () => { cancelled = true; };
  }, [clientId]);

  function toggleCollapse() {
    setCollapsed(!collapsed);
  }

  function refresh() {
    startTransition(async () => {
      // Keep the currently-rendered brief on screen during a manual refresh —
      // nulling it here used to blank the card back to BriefSkeleton on every
      // "Refresh" click. isPending (via aria-busy below) already communicates
      // the in-flight state; data is only replaced on a successful response.
      try {
        const r = await fetch(`/api/coach/clients/${clientId}/session-brief?refresh=1`, { cache: "no-store" });
        if (r.ok) setData((await r.json()) as BriefPayload);
        else      setError("Refresh failed");
      } catch { setError("Refresh failed"); }
    });
  }

  if (error) {
    // Silent rather than scary — a missing brief shouldn't block the rest
    // of the page. Coach still has the full ClientView below.
    return null;
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm mb-4 overflow-hidden" aria-labelledby="session-brief-heading">
      {/* The header is a convenience mouse target only — the chevron button
          below is the accessible toggle (a role="button" header wrapping real
          <button>s is a nested-interactive violation). */}
      <header
        className="flex items-center justify-between p-4 sm:px-5 sm:py-4 cursor-pointer select-none border-b border-stone-100 dark:border-white/8"
        onClick={toggleCollapse}
      >
        <div className="min-w-0">
          <h2 id="session-brief-heading" className="text-sm font-bold text-brand-black dark:text-ink-50 flex items-center gap-2">
            <span aria-hidden="true">📋</span> Pre-session brief
            {data?.fromCache && (
              <span className="text-xs font-normal text-gray-500 dark:text-ink-50/65" title={`Cached ${new Date(data.generatedAt).toLocaleString()}`}>
                cached
              </span>
            )}
          </h2>
          {!collapsed && (
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
              AI-generated from your session notes — review full notes before each session
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {!collapsed && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); refresh(); }}
              disabled={pending}
              className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline disabled:opacity-50 px-2 min-h-[32px]"
              title="Recompute from latest data (bypasses 4-hour cache)"
            >
              {pending ? "Refreshing…" : "Refresh"}
            </button>
          )}
          <button
            type="button"
            aria-label={collapsed ? "Expand brief" : "Collapse brief"}
            aria-expanded={!collapsed}
            aria-controls="session-brief-body"
            onClick={(e) => { e.stopPropagation(); toggleCollapse(); }}
            className="text-gray-500 dark:text-ink-50/65 hover:text-gray-700 dark:hover:text-ink-50/80 min-h-[32px] px-2"
          >
            <span aria-hidden="true">{collapsed ? "▾" : "▴"}</span>
          </button>
        </div>
      </header>

      {!collapsed && (
        <div
          id="session-brief-body"
          className={`p-4 sm:px-5 sm:py-5 transition-opacity ${pending ? "opacity-60" : ""}`}
          aria-busy={pending}
        >
          {!data ? <BriefSkeleton /> : <BriefBody brief={data.brief} />}
        </div>
      )}
    </section>
  );
}

function BriefSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="space-y-3 animate-pulse">
      <div className="h-3 w-3/4 bg-stone-200 dark:bg-ink-750 rounded" />
      <div className="grid grid-cols-2 gap-3 mt-3">
        <div className="h-12 bg-stone-200 dark:bg-ink-750 rounded" />
        <div className="h-12 bg-stone-200 dark:bg-ink-750 rounded" />
      </div>
      <div className="h-3 w-1/2 bg-stone-200 dark:bg-ink-750 rounded mt-3" />
      <div className="h-3 w-2/3 bg-stone-200 dark:bg-ink-750 rounded" />
    </div>
  );
}

function BriefBody({ brief }: { brief: Brief }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-brand-black dark:text-ink-50 leading-relaxed">
        <strong>Insight:</strong> {brief.topInsight}
      </p>

      <div className="grid grid-cols-2 gap-3">
        <Metric
          label="Last session"
          value={brief.daysSinceLastSession === null ? "—" : `${brief.daysSinceLastSession}d ago`}
          tooltip="Days since you last logged a session note for this client"
        />
        <Metric
          label="Health score"
          value={brief.budgetHealthScore === null ? "—" : String(brief.budgetHealthScore)}
          sub={brief.budgetHealthDelta !== null && brief.budgetHealthDelta !== 0
            ? `${brief.budgetHealthDelta > 0 ? "+" : ""}${brief.budgetHealthDelta} vs prior`
            : undefined}
          tooltip="Composite budget health score (0-100), updated weekly"
        />
      </div>

      {brief.categoryAlerts.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">Category Alerts</p>
          <ul className="space-y-1">
            {brief.categoryAlerts.map((a) => (
              <li key={a.category} className="text-xs text-gray-600 dark:text-ink-50/65">
                <span className="font-semibold text-brand-black dark:text-ink-50">{a.category}</span>
                {" — "}
                <span className={a.status === "over" ? "text-rose-600 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400"}>
                  {a.status} budget by {a.percentDiff}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {brief.suggestedTopics.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Conversation starters
            <span className="ml-1 text-gray-500 dark:text-ink-50/65" title="Generated by AI from this client's recent data">ⓘ</span>
          </p>
          <ol className="space-y-1.5 list-decimal list-inside">
            {brief.suggestedTopics.map((t, i) => (
              <li key={i} className="text-sm text-gray-700 dark:text-ink-50/80">{t}</li>
            ))}
          </ol>
        </div>
      )}

      {brief.recentWins.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">Recent Wins</p>
          <ul className="space-y-1">
            {brief.recentWins.map((w, i) => (
              <li key={i} className="text-xs text-emerald-700 dark:text-emerald-400">✓ {w}</li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-[11px] text-gray-500 dark:text-ink-50/65 border-t border-stone-100 dark:border-white/8 pt-3">
        AI-generated summary — may omit important context. Review your full session notes before each session.
      </p>
    </div>
  );
}

function Metric({ label, value, sub, tooltip }: { label: string; value: string; sub?: string; tooltip?: string }) {
  return (
    <div className="bg-stone-50 dark:bg-ink-750 rounded-lg p-3" title={tooltip}>
      <p className="text-[10px] font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">{label}</p>
      <p className="text-base font-bold text-brand-black dark:text-ink-50 tabular-nums">{value}</p>
      {sub && <p className="text-[10px] text-gray-500 dark:text-ink-50/65 mt-0.5">{sub}</p>}
    </div>
  );
}
