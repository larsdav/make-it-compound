"use client";

import { startTransition, useEffect, useOptimistic, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Notification } from "@/lib/types/db";
import { useNotificationStream } from "@/lib/hooks/useNotificationStream";
import {
  markNotificationRead,
  markAllNotificationsRead,
  dismissNotification,
} from "./actions";

interface Props {
  initialNotifications: Notification[];
  initialUnread:        number;
}

/**
 * Header bell â€” shows the unread count, opens a dropdown panel of recent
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

  // Live notification list. Seeded from SSR props, then mutated by
  // server-pushed events over the WebSocket and by optimistic dismisses.
  const [live, setLive] = useState<Notification[]>(initialNotifications);
  // Keep `live` in sync if the parent re-renders with fresh SSR data
  // (router.refresh after a server action). We only replace when the
  // SSR array identity changes, not on every render.
  const lastInitial = useRef(initialNotifications);
  if (lastInitial.current !== initialNotifications) {
    lastInitial.current = initialNotifications;
    setLive(initialNotifications);
  }

  useNotificationStream({
    onNotification: (n) => {
      setLive((curr) => (curr.some((x) => x.id === n.id) ? curr : [n, ...curr].slice(0, 50)));
    },
    onMarkRead: (id) => {
      setLive((curr) => curr.map((n) => (n.id === id && !n.read_at ? { ...n, read_at: new Date().toISOString() } : n)));
    },
    onDismiss: (id) => {
      setLive((curr) => curr.filter((n) => n.id !== id));
    },
  });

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
    await markAllNotificationsRead();
    router.refresh();
  }

  async function handleDismiss(id: string) {
    startTransition(async () => {
      removeOptimistically(id);
      const fd = new FormData();
      fd.set("id", id);
      await dismissNotification(fd);
      router.refresh();
    });
  }

  async function handleClick(id: string, actionUrl: string | null) {
    const fd = new FormData();
    fd.set("id", id);
    await markNotificationRead(fd);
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
        className="relative p-2 rounded-full hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors text-slate-600 dark:text-slate-300"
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
          // Single absolute panel anchored to the bell wrapper's right edge
          // across every viewport. Width grows by breakpoint:
          //   â€¢ Phone   (< sm):  380px, capped at 92vw so a 320-CSS-px phone
          //                      can't overflow horizontally.
          //   â€¢ Tablet  (sm):    420px â€” a small phone landscape size.
          //   â€¢ Desktop (lg):    clamp(360px, 25vw, 520px) â€” about a quarter
          //                      of the page, never too narrow on a small
          //                      laptop, never too wide on an ultrawide.
          // top-full + mt-2 drops the panel just below the bell button.
          className="absolute right-0 top-full mt-2 z-50 w-[380px] sm:w-[420px] lg:w-[clamp(360px,25vw,520px)] max-w-[92vw] bg-white dark:bg-gray-900 rounded-2xl shadow-lg border border-stone-100 dark:border-gray-800 overflow-hidden"
        >
          <header className="flex items-center justify-between px-4 py-3 border-b border-stone-100 dark:border-gray-800">
            <h2 className="text-sm font-bold text-brand-black dark:text-white">Notifications</h2>
            <div className="flex items-center gap-3">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAll}
                  className="text-xs font-semibold text-brand-green hover:underline"
                >
                  Mark all read
                </button>
              )}
              <button
                type="button"
                aria-label="Close notifications"
                onClick={() => setOpen(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 text-xl leading-none p-1 -mr-1"
              >
                Ã—
              </button>
            </div>
          </header>

          <div className="max-h-[480px] overflow-y-auto">
            {items.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-slate-500">You&apos;re all caught up.</p>
            ) : (
              <ul>
                {items.map((n) => (
                  <li
                    key={n.id}
                    className={`px-4 py-3 border-b border-stone-100 dark:border-gray-800 last:border-0 ${n.read_at ? "" : "bg-brand-cream/40 dark:bg-amber-950/10"}`}
                  >
                    <div className="flex items-start gap-2">
                      <div className="flex-1 min-w-0">
                        {n.action_url ? (
                          <button
                            type="button"
                            onClick={() => handleClick(n.id, n.action_url)}
                            className="block text-left w-full hover:underline"
                          >
                            <p className="text-sm font-semibold text-brand-black dark:text-white">{n.title}</p>
                            {n.body && <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{n.body}</p>}
                          </button>
                        ) : (
                          <>
                            <p className="text-sm font-semibold text-brand-black dark:text-white">{n.title}</p>
                            {n.body && <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{n.body}</p>}
                          </>
                        )}
                        <p className="text-[10px] text-slate-400 mt-1">{formatRelative(n.created_at)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDismiss(n.id)}
                        aria-label={`Dismiss notification: ${n.title}`}
                        className="text-slate-300 hover:text-slate-600 dark:text-slate-600 dark:hover:text-slate-300 text-lg leading-none"
                      >
                        Ã—
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <footer className="px-4 py-2 border-t border-stone-100 dark:border-gray-800 text-center">
            <Link href="/app/settings" className="text-xs text-slate-500 hover:underline">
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
