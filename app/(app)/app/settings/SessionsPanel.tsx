"use client";

import { useState, useTransition, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { revokeSessionAction, revokeAllOtherSessionsAction } from "./sessions-actions";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";

/**
 * Returns false during SSR + the first client render, true thereafter.
 * Used to gate non-deterministic UI (relative timestamps that depend on
 * Date.now()) so the first paint matches the server-rendered HTML and
 * React doesn't bail with hydration error #418.
 *
 * useSyncExternalStore is the canonical pattern for "am I hydrated yet"
 * because React guarantees serverSnapshot returns during SSR and the
 * subscribe/getSnapshot path runs after hydration — no setState-in-effect
 * lint rule violation.
 */
function useHydrated(): boolean {
  return useSyncExternalStore(
    () => () => {},   // no-op subscribe (we never need to re-render)
    () => true,       // client snapshot
    () => false,      // server snapshot
  );
}

interface SessionRow {
  id:             string;
  device_label:   string | null;
  ip:             string | null;
  last_active_at: string;
  created_at:     string;
  isCurrent:      boolean;
}

export default function SessionsPanel({ sessions }: { sessions: SessionRow[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const confirmTrapRef = useFocusTrap(confirmAll, () => setConfirmAll(false));
  // Hydration-gated so relative timestamps (which depend on Date.now())
  // only render after hydration. Server-rendered HTML shows the absolute
  // time; the client swaps in "5 min ago" on the next tick.
  const mounted = useHydrated();

  function handleRevoke(sessionId: string) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await revokeSessionAction(sessionId);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        router.refresh();
      } catch {
        setError("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  function handleRevokeAllOthers() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await revokeAllOtherSessionsAction();
        setConfirmAll(false);
        if (!result.ok) {
          if (result.stepUpUrl) {
            window.location.href = result.stepUpUrl;
            return;
          }
          setError(result.error);
          return;
        }
        router.refresh();
      } catch {
        setError("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  const otherCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <div>
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <p className="text-sm font-semibold text-brand-black dark:text-ink-50">
            Active Sessions
          </p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
            Where you&apos;re currently signed in. Revoke anything you don&apos;t recognize.
          </p>
        </div>
        {otherCount > 0 && (
          <button
            type="button"
            onClick={() => setConfirmAll(true)}
            className="flex-shrink-0 text-xs font-semibold text-rose-600 hover:text-rose-700 transition-colors"
          >
            Sign Out Everywhere Else
          </button>
        )}
      </div>

      {sessions.length === 0 ? (
        <p className="text-sm text-gray-500 italic">No active sessions found.</p>
      ) : (
        <ul className="space-y-2">
          {sessions.map((s) => (
            <li
              key={s.id}
              className="flex items-center justify-between gap-4 py-3 px-4 bg-stone-50 dark:bg-ink-750 rounded-xl"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-brand-black dark:text-ink-50 truncate">
                    {s.device_label ?? "Unknown device"}
                  </p>
                  {s.isCurrent && (
                    <span className="flex-shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-brand-green dark:bg-pine-deep text-white">
                      This device
                    </span>
                  )}
                </div>
                <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 truncate">
                  {s.ip ?? "Unknown IP"} · last active{" "}
                  <time dateTime={s.last_active_at}>
                    {mounted ? formatRelative(s.last_active_at) : formatAbsolute(s.last_active_at)}
                  </time>
                </p>
              </div>
              {!s.isCurrent && (
                <button
                  type="button"
                  onClick={() => handleRevoke(s.id)}
                  disabled={isPending}
                  className="flex-shrink-0 text-xs font-semibold text-rose-600 hover:text-rose-700 transition-colors disabled:opacity-50"
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 rounded-xl px-4 py-3">
          {error}
        </p>
      )}

      {confirmAll && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            ref={confirmTrapRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="revoke-all-dialog-title"
            className="bg-white dark:bg-ink-800 rounded-2xl p-6 max-w-sm w-full shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <h2 id="revoke-all-dialog-title" className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
              Sign Out Everywhere Else?
            </h2>
            <p className="text-sm text-gray-500 mb-6">
              Every other browser or device you&apos;ve signed in from will need
              to sign back in. Your current session stays active.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmAll(false)}
                className="flex-1 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/5 text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRevokeAllOthers}
                disabled={isPending}
                className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 transition-colors disabled:opacity-50"
              >
                {isPending ? "Signing out…" : "Sign Out Everywhere"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function formatRelative(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "unknown";
  const diff = Date.now() - ts;
  const sec = Math.floor(diff / 1000);
  if (sec < 60)         return "just now";
  if (sec < 3600)       return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400)      return `${Math.floor(sec / 3600)} hr ago`;
  if (sec < 86400 * 7)  return `${Math.floor(sec / 86400)} days ago`;
  return new Date(iso).toLocaleDateString();
}

/** Stable, locale-free formatting used during SSR so server + client agree
 *  on the first paint. Once mounted we swap to the relative form. */
function formatAbsolute(iso: string): string {
  // ISO 8601 → "2026-05-22 13:24"
  return iso.slice(0, 10) + " " + iso.slice(11, 16);
}
