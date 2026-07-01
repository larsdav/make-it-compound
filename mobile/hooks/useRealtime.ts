import { useEffect } from "react";
import { AppState, DeviceEventEmitter } from "react-native";
import { api } from "../lib/api";
import { queryClient } from "../lib/queryClient";
import { queryKeys } from "../constants/queryKeys";

/** Emitted when the coach pushes a screen during a live session. */
export const SESSION_NAV_EVENT = "mic:session-nav";

/**
 * Live invalidation over the consumer worker's NotificationHub Durable
 * Object — the mobile mirror of lib/hooks/useNotificationStream.ts on web.
 *
 * Connects while the app is foregrounded (token via GET
 * /api/notifications/token, bearer-authenticated), reconnects with
 * exponential backoff, and tears the socket down in the background to
 * save battery. Messages map onto TanStack Query invalidations, so screens
 * refresh without pull-to-refresh:
 *   notification / mark_read / dismiss → notifications list + boot badge
 *   invalidate {tables}                → the matching query keys
 */
const TABLE_KEYS: Record<string, readonly (readonly string[])[]> = {
  transactions:  [queryKeys.transactions.all, queryKeys.dashboard, queryKeys.budget.all],
  budgets:       [queryKeys.budget.all, queryKeys.dashboard],
  accounts:      [queryKeys.accounts, queryKeys.dashboard],
  goals:         [queryKeys.goals.all],
  debts:         [queryKeys.debts.all],
  notifications: [queryKeys.notifications.list, queryKeys.boot],
  coach_messages: [queryKeys.coach.messages],
};

export function useRealtime(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    let socket: WebSocket | null = null;
    let reconnect: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let closed = false;

    const invalidateNotifications = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.list });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
    };

    async function connect() {
      if (closed) return;
      try {
        const { token, wsUrl } = await api.notifications.streamToken();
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
          if (parsed.type === "notification" || parsed.type === "mark_read" || parsed.type === "dismiss") {
            invalidateNotifications();
          } else if (parsed.type === "invalidate") {
            const tables = (parsed.payload as { tables?: string[] })?.tables ?? [];
            for (const t of tables) {
              for (const key of TABLE_KEYS[t] ?? []) {
                void queryClient.invalidateQueries({ queryKey: key });
              }
            }
          } else if (parsed.type === "session_nav") {
            const nav = parsed.payload as { path?: string; coachName?: string | null } | undefined;
            if (nav?.path) {
              DeviceEventEmitter.emit(SESSION_NAV_EVENT, nav);
            }
          }
        };
        ws.onclose = () => {
          if (!closed) scheduleReconnect();
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {
            // noop
          }
        };
      } catch {
        // 503 (not configured) and 401 surface here as ApiError — backoff
        // handles transient failures; persistent ones just go quiet, and
        // pull-to-refresh remains the fallback everywhere.
        scheduleReconnect();
      }
    }

    function scheduleReconnect() {
      attempt = Math.min(attempt + 1, 5);
      const delayMs = Math.min(1000 * 2 ** (attempt - 1), 30_000);
      reconnect = setTimeout(() => void connect(), delayMs);
    }

    function teardown() {
      if (reconnect) clearTimeout(reconnect);
      reconnect = null;
      try {
        socket?.close();
      } catch {
        // noop
      }
      socket = null;
    }

    // Foreground-only: close in background, reconnect on return.
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        if (!socket && !reconnect && !closed) void connect();
      } else {
        teardown();
      }
    });

    void connect();
    return () => {
      closed = true;
      teardown();
      sub.remove();
    };
  }, [enabled]);
}
