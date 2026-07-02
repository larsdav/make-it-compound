"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * Client-side companion to the server-side idle timeout in lib/session-timeout.
 *
 * The server enforces the timeout on every authenticated request, but a tab
 * sitting on a static page (e.g. /app/accounts open while the user walks
 * away) never makes another request, so sensitive data stays on screen
 * until the user clicks something. This watcher:
 *
 *   1. Tracks real user activity (mousemove, keydown, click, scroll, touch).
 *   2. After IDLE_TIMEOUT_MS - WARN_BEFORE_MS of true inactivity, shows a
 *      sonner toast with a "Stay signed in" action.
 *   3. After IDLE_TIMEOUT_MS with no activity AND no acknowledgement,
 *      POSTs /api/auth/sign-out and redirects to the sign-in page.
 *
 * Also wires up the multi-tab logout BroadcastChannel — when one tab logs
 * out (manual or idle), other open tabs in the same browser receive the
 * `logout` message and redirect themselves so sensitive data stops being
 * rendered everywhere.
 */
const IDLE_TIMEOUT_MS = 120 * 60 * 1000; // 120 min — must match lib/session-timeout.IDLE_TIMEOUT_MS
const WARN_BEFORE_MS  = 60 * 1000;       // show "you're about to be signed out" 1 min before
const ACTIVITY_EVENTS = ["mousedown", "mousemove", "keydown", "touchstart", "scroll"] as const;

export default function IdleWatcher() {
  useEffect(() => {
    let warnTimer:   ReturnType<typeof setTimeout> | null = null;
    let logoutTimer: ReturnType<typeof setTimeout> | null = null;
    let warnToastId: string | number | null = null;
    let bc:          BroadcastChannel | null = null;

    function clearTimers() {
      if (warnTimer)   { clearTimeout(warnTimer);   warnTimer = null; }
      if (logoutTimer) { clearTimeout(logoutTimer); logoutTimer = null; }
      if (warnToastId !== null) { toast.dismiss(warnToastId); warnToastId = null; }
    }

    function doLogout() {
      // Tell other tabs first so they unmount sensitive UI immediately.
      try { bc?.postMessage({ type: "logout" }); } catch { /* noop */ }
      void fetch("/api/auth/sign-out", { method: "POST" }).finally(() => {
        window.location.href = "/auth/sign-in?reason=session_timeout";
      });
    }

    function reset() {
      clearTimers();
      warnTimer = setTimeout(() => {
        warnToastId = toast.warning(
          "You'll be signed out for inactivity in 1 minute.",
          {
            duration: WARN_BEFORE_MS,
            action: {
              label: "Stay Signed In",
              // Triggering any activity already resets the timers, but the
              // user might click the toast directly without moving the mouse
              // first. The ping refreshes the server-side mic-activity cookie
              // itself (the route is outside the middleware matcher). A 401
              // means the session is already past a hard cap — staying is not
              // possible, so log out instead of silently resetting a client
              // timer the server will bounce on the next navigation.
              onClick: () => {
                void fetch("/api/auth/ping", { method: "GET" })
                  .then((r) => { if (r.status === 401) doLogout(); })
                  .catch(() => { /* noop — offline; next navigation decides */ });
                reset();
              },
            },
          },
        );
      }, Math.max(0, IDLE_TIMEOUT_MS - WARN_BEFORE_MS));
      logoutTimer = setTimeout(doLogout, IDLE_TIMEOUT_MS);
    }

    // Multi-tab logout — listen for a logout from any other tab and follow
    // suit. BroadcastChannel is available in every browser that supports
    // service workers (effectively everything Compound targets); wrap in
    // try/catch for old Safari fallback.
    try {
      bc = new BroadcastChannel("mic-auth");
      bc.onmessage = (e: MessageEvent) => {
        const data = e.data as { type?: string } | null;
        if (data?.type === "logout") {
          // Don't re-broadcast — just redirect this tab.
          clearTimers();
          window.location.href = "/auth/sign-in?reason=session_timeout";
        }
      };
    } catch { /* noop */ }

    for (const ev of ACTIVITY_EVENTS) {
      window.addEventListener(ev, reset, { passive: true });
    }
    reset();

    return () => {
      for (const ev of ACTIVITY_EVENTS) {
        window.removeEventListener(ev, reset);
      }
      clearTimers();
      bc?.close();
    };
  }, []);

  return null;
}
