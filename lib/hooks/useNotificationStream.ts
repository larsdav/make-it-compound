"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import type { Notification } from "@/lib/types/db";

interface Callbacks {
  onNotification: (n: Notification) => void;
  onMarkRead?:    (id: string) => void;
  onDismiss?:     (id: string) => void;
}

interface TokenResponse {
  token:            string;
  wsUrl:            string;
  expiresInSeconds: number;
}

/**
 * Opens a WebSocket to the consumer worker's NotificationHub Durable Object
 * and invokes callbacks as messages arrive. Reconnects with exponential
 * backoff on close (1s → 2s → 4s … capped at 30s) and refreshes the token
 * before each connect.
 *
 * Mounted by NotificationsBell. Safe to mount multiple times — each mount
 * gets its own socket, but the DO will fan out to all of them.
 */
export function useNotificationStream(cb: Callbacks): void {
  const cbRef = useRef(cb);
  // Keep the ref pointed at the latest callbacks without writing during render.
  useLayoutEffect(() => {
    cbRef.current = cb;
  });

  useEffect(() => {
    let socket:    WebSocket | null = null;
    let reconnect: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let closed  = false;

    async function connect() {
      if (closed) return;
      try {
        const res = await fetch("/api/notifications/token", { credentials: "include" });
        // 503 = "notifications not configured" (env missing). Permanent until
        // the server gets `SUPABASE_JWT_SECRET` + `CONSUMER_WORKER_URL` — no
        // value in retrying every few seconds and log-spamming in dev.
        if (res.status === 503) {
          closed = true;
          return;
        }
        // 401 = session expired / signed out. Don't reconnect — the next
        // request would just 401 again. Tell other tabs and let the user's
        // next navigation hit middleware and redirect to sign-in.
        if (res.status === 401) {
          closed = true;
          try {
            const bc = new BroadcastChannel("mic-auth");
            bc.postMessage({ type: "logout" });
            bc.close();
          } catch { /* noop */ }
          return;
        }
        if (!res.ok) throw new Error(`token fetch ${res.status}`);
        const { token, wsUrl } = await res.json() as TokenResponse;

        const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
        socket = ws;

        ws.onopen = () => {
          attempt = 0;
        };

        ws.onmessage = (ev) => {
          let parsed: { type: string; payload?: unknown };
          try {
            parsed = JSON.parse(ev.data as string);
          } catch {
            return;
          }
          if (parsed.type === "notification" && parsed.payload) {
            cbRef.current.onNotification(parsed.payload as Notification);
          } else if (parsed.type === "mark_read") {
            const id = (parsed.payload as { id?: string })?.id;
            if (id) cbRef.current.onMarkRead?.(id);
          } else if (parsed.type === "dismiss") {
            const id = (parsed.payload as { id?: string })?.id;
            if (id) cbRef.current.onDismiss?.(id);
          } else if (parsed.type === "session_nav") {
            // Live session mode (2026-06-12): the coach directed this
            // client's app to a screen. SessionFollowListener (mounted in
            // the (app) layout) shows the follow prompt / auto-follows.
            const nav = parsed.payload as { path?: string; coachName?: string | null } | undefined;
            if (nav?.path) {
              window.dispatchEvent(new CustomEvent("mic:session-nav", { detail: nav }));
            }
          } else if (parsed.type === "invalidate") {
            // Fan out to any RealtimeMount listening on the window. Done as
            // an event rather than another callback so multiple consumers
            // (different tables on different pages) can each react without
            // having to thread props through every layout.
            const tables = (parsed.payload as { tables?: string[] })?.tables ?? [];
            if (tables.length > 0) {
              window.dispatchEvent(new CustomEvent("mic:invalidate", { detail: { tables } }));
            }
          }
        };

        ws.onclose = () => {
          if (closed) return;
          scheduleReconnect();
        };

        ws.onerror = () => {
          try { ws.close(); } catch { /* noop */ }
        };
      } catch {
        scheduleReconnect();
      }
    }

    function scheduleReconnect() {
      attempt = Math.min(attempt + 1, 5);
      const delayMs = Math.min(1000 * 2 ** (attempt - 1), 30_000);
      reconnect = setTimeout(connect, delayMs);
    }

    connect();

    return () => {
      closed = true;
      if (reconnect) clearTimeout(reconnect);
      if (socket && socket.readyState <= WebSocket.OPEN) {
        try { socket.close(); } catch { /* noop */ }
      }
    };
  }, []);
}
