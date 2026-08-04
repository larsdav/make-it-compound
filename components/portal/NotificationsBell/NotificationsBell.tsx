"use client";

import { startTransition, useEffect, useMemo, useOptimistic, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Notification } from "@/lib/types/db";
import { useNotificationStream } from "@/lib/hooks/useNotificationStream";
import { toastActionError, isStaleDeploymentError, toastStaleDeployment } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";
import {
  markNotificationRead,
  markAllNotificationsRead,
  dismissNotification,
  dismissAllNotifications,
} from "./actions";

interface Props {
  initialNotifications: Notification[];
  initialUnread:        number;
}

// Realtime deltas tracked since the component mounted. Three orthogonal
// pieces — newly arrived, marked-read, dismissed — collapsed into one
// reducer so the dispatch sites read uniformly and the dedup guards
// (return same state if the id is already present) live in one place.
interface WsState {
  added:     Notification[];
  readIds:   ReadonlySet<string>;
  dismissed: ReadonlySet<string>;
}
type WsAction =
  | { type: "added";         n: Notification }
  | { type: "read";          id: string }
  | { type: "dismissed";     id: string }
  | { type: "dismissedMany"; ids: string[] };

function wsReducer(state: WsState, action: WsAction): WsState {
  switch (action.type) {
    case "added":
      if (state.added.some((x) => x.id === action.n.id)) return state;
      return { ...state, added: [action.n, ...state.added] };
    case "read":
      if (state.readIds.has(action.id)) return state;
      return { ...state, readIds: new Set(state.readIds).add(action.id) };
    case "dismissed":
      if (state.dismissed.has(action.id)) return state;
      return { ...state, dismissed: new Set(state.dismissed).add(action.id) };
    case "dismissedMany": {
      const next = new Set(state.dismissed);
      for (const id of action.ids) next.add(id);
      return { ...state, dismissed: next };
    }
  }
}
const INITIAL_WS: WsState = { added: [], readIds: new Set(), dismissed: new Set() };

/**
 * Header bell — shows the unread count, opens a dropdown panel of recent
 * notifications. Realtime subscription on `notifications` filtered by
 * `user_id=eq.<self>` keeps the list and badge in sync without router
 * refreshes. Mark-read and dismiss go through server actions.
 *
 * Reads the list directly from props (no useState mirror) so the parent
 * server component re-render after router.refresh() or a Realtime event
 * drives the UI. useOptimistic + startTransition gives instant feedback
 * when the user dismisses a row.
 */
export default function NotificationsBell({ initialNotifications, initialUnread }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const wrapperRef      = useRef<HTMLDivElement>(null);

  // Live deltas pushed over the WebSocket since this component mounted.
  // The final list is derived from props + deltas via useMemo — no
  // prop-to-state sync, so router.refresh() flows through cleanly.
  const [ws, dispatchWs] = useReducer(wsReducer, INITIAL_WS);

  useNotificationStream({
    onNotification: (n)  => dispatchWs({ type: "added",     n }),
    onMarkRead:     (id) => dispatchWs({ type: "read",      id }),
    onDismiss:      (id) => dispatchWs({ type: "dismissed", id }),
  });

  const live = useMemo<Notification[]>(() => {
    const seen = new Set<string>();
    const out: Notification[] = [];
    for (const n of ws.added) {
      if (ws.dismissed.has(n.id)) continue;
      seen.add(n.id);
      out.push(ws.readIds.has(n.id) && !n.read_at ? { ...n, read_at: new Date().toISOString() } : n);
    }
    for (const n of initialNotifications) {
      if (seen.has(n.id) || ws.dismissed.has(n.id)) continue;
      out.push(ws.readIds.has(n.id) && !n.read_at ? { ...n, read_at: new Date().toISOString() } : n);
    }
    return out.slice(0, 50);
  }, [initialNotifications, ws]);

  const [items, removeOptimistically] = useOptimistic(
    live,
    (current: Notification[], idToRemove: string) => current.filter((n) => n.id !== idToRemove),
  );
  const unread = items.filter((n) => !n.read_at).length;
  // Avoid an unused-binding warning while keeping the prop in the API.
  void initialUnread;

  // Close the dropdown on outside click.
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  async function handleMarkAll() {
    try {
      await markAllNotificationsRead();
    } catch (err) {
      logClientError("notifications.mark_all_read_failed", err, { module: "portal.notifications-bell" });
      toastActionError(err, "Couldn't mark those as read. Check your connection and try again.");
      return;
    }
    router.refresh();
  }

  async function handleClearAll() {
    // Optimistically wipe the list — drop every current id into the dismissed
    // set so the merged `live` array empties immediately.
    dispatchWs({ type: "dismissedMany", ids: items.map((n) => n.id) });
    try {
      await dismissAllNotifications();
    } catch (err) {
      // The optimistic wipe already emptied the panel and the old code's
      // router.refresh() never ran on a throw — so the list stayed visually
      // cleared while every notification was still there. Refresh to re-sync.
      logClientError("notifications.dismiss_all_failed", err, { module: "portal.notifications-bell" });
      toastActionError(err, "Couldn't clear your notifications. Check your connection and try again.");
      router.refresh();
      return;
    }
    router.refresh();
  }

  async function handleDismiss(id: string) {
    startTransition(async () => {
      removeOptimistically(id);
      const fd = new FormData();
      fd.set("id", id);
      try {
        await dismissNotification(fd);
      } catch (err) {
        logClientError("notifications.dismiss_failed", err, { module: "portal.notifications-bell" });
        toastActionError(err, "Couldn't dismiss that notification. Check your connection and try again.");
        router.refresh();   // undo the optimistic removal from server state
        return;
      }
      router.refresh();
    });
  }

  async function handleClick(id: string, actionUrl: string | null) {
    const fd = new FormData();
    fd.set("id", id);
    try {
      await markNotificationRead(fd);
    } catch (err) {
      // Opening the notification is the user's actual intent and the read flag
      // is cosmetic, so a failed mark-read logs and still navigates rather than
      // trapping the click. Skew still surfaces via the global watcher.
      logClientError("notifications.mark_read_failed", err, { module: "portal.notifications-bell" });
      if (isStaleDeploymentError(err)) toastStaleDeployment();
    }
    setOpen(false);
    if (actionUrl) router.push(actionUrl);
    else router.refresh();
  }

  return (
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Notifications${unread > 0 ? ` (${unread} unread)` : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative p-2 rounded-full hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors text-gray-600 dark:text-ink-50/80"
      >
        <BellIcon />
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold leading-[18px] text-center"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          // Mobile (< lg): the bell lives in the fixed top bar at right-[104px]
          //   (clear of the ThemeToggle), NOT at the viewport edge — so an
          //   absolute panel anchored to the bell's right edge would overflow
          //   off the LEFT of a narrow phone while wasting 104px on the right.
          //   Instead pin a full-width sheet to the viewport (fixed, left/right
          //   inset) just below the bar so it always fits and is easy to tap.
          // Desktop (lg): an in-flow sticky bar owns the bell at the right edge,
          //   so anchor an absolute dropdown to its right edge — width
          //   clamp(360px, 25vw, 520px), about a quarter page, never too narrow
          //   on a small laptop nor too wide on an ultrawide.
          className="fixed left-2 right-2 top-14 z-50 lg:absolute lg:left-auto lg:right-0 lg:top-full lg:mt-2 w-auto lg:w-[clamp(360px,25vw,520px)] bg-white dark:bg-ink-800 rounded-2xl shadow-lg border border-stone-100 dark:border-white/8 overflow-hidden"
        >
          <header className="flex items-center justify-between px-4 py-3 border-b border-stone-100 dark:border-white/8">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Notifications</h2>
            <div className="flex items-center gap-3">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAll}
                  className="text-xs font-semibold text-brand-green hover:underline"
                >
                  Mark All Read
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="text-xs font-semibold text-gray-500 hover:text-rose-600 dark:hover:text-rose-400 hover:underline"
                >
                  Clear All
                </button>
              )}
              <button
                type="button"
                aria-label="Close notifications"
                onClick={() => setOpen(false)}
                className="text-gray-400 hover:text-gray-700 dark:hover:text-ink-50 text-xl leading-none p-1 -mr-1"
              >
                ×
              </button>
            </div>
          </header>

          <div className="max-h-[60vh] lg:max-h-[480px] overflow-y-auto">
            {items.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-gray-500">You&apos;re all caught up.</p>
            ) : (
              <ul>
                {items.map((n) => (
                  <li
                    key={n.id}
                    className={`px-4 py-3 border-b border-stone-100 dark:border-white/8 last:border-0 ${n.read_at ? "" : "bg-brand-cream/40 dark:bg-amber-950/10"}`}
                  >
                    <div className="flex items-start gap-2">
                      <div className="flex-1 min-w-0">
                        {n.action_url ? (
                          <button
                            type="button"
                            onClick={() => handleClick(n.id, n.action_url)}
                            className="block text-left w-full hover:underline"
                          >
                            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{n.title}</p>
                            {n.body && <p className="text-xs text-gray-600 dark:text-ink-50/65 mt-0.5">{n.body}</p>}
                          </button>
                        ) : (
                          <>
                            <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{n.title}</p>
                            {n.body && <p className="text-xs text-gray-600 dark:text-ink-50/65 mt-0.5">{n.body}</p>}
                          </>
                        )}
                        <p className="text-[10px] text-gray-400 mt-1">{formatRelative(n.created_at)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDismiss(n.id)}
                        aria-label={`Dismiss notification: ${n.title}`}
                        className="text-gray-300 hover:text-gray-600 dark:text-ink-50/40 dark:hover:text-ink-50/80 text-lg leading-none"
                      >
                        ×
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <footer className="px-4 py-2 border-t border-stone-100 dark:border-white/8 text-center">
            <Link href="/app/settings" className="text-xs text-gray-500 hover:underline">
              Notification settings
            </Link>
          </footer>
        </div>
      )}
    </div>
  );
}

function BellIcon() {
  return (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0 1 18 14.158V11a6.002 6.002 0 0 0-4-5.659V5a2 2 0 1 0-4 0v.341A6.002 6.002 0 0 0 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0a3 3 0 1 1-6 0" />
    </svg>
  );
}

function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  const sec  = Math.floor((Date.now() - then) / 1000);
  if (sec < 60)       return "just now";
  if (sec < 3600)     return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86_400)   return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86_400)}d ago`;
}
