/**
 * Realtime push channel — opens a WebSocket to the consumer worker's
 * NotificationHub Durable Object and routes `mic:invalidate` events
 * into React Query cache invalidation.
 *
 * Lifecycle:
 *   - Opened once auth status flips to signed-in
 *   - Closed when the app backgrounds (battery + iOS will suspend anyway)
 *     and reopened when it foregrounds
 *   - Reconnect with exponential backoff (2s → 4s → 8s, cap 30s)
 *
 * The short-lived JWT (60s TTL) comes from /api/notifications/token; we
 * re-mint before each connect attempt, so reconnects automatically pick
 * up a fresh token instead of failing on auth.
 */

import { useEffect, useRef } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { getNotificationToken } from "@/api/endpoints";
import { qk } from "@/api/queryClient";

interface InvalidatePayload {
  type:   "mic:invalidate";
  tables: string[];
}

// Map a server-side table name onto the query-key slices a UI screen
// would care about. Keep this conservative — over-invalidation is fine
// (one refetch), under-invalidation leaves stale data on screen.
function invalidateForTables(qc: ReturnType<typeof useQueryClient>, tables: string[]) {
  for (const t of tables) {
    switch (t) {
      case "transactions":
        qc.invalidateQueries({ queryKey: ["transactions"] });
        // New/changed transfers shift the saving + investing rollup.
        qc.invalidateQueries({ queryKey: qk.wealthBuilding });
        break;
      case "accounts":
        qc.invalidateQueries({ queryKey: qk.accounts.all });
        break;
      case "plaid_items":
        qc.invalidateQueries({ queryKey: qk.accounts.all });
        break;
      case "subscriptions":
        qc.invalidateQueries({ queryKey: qk.boot });
        break;
      case "notifications":
        qc.invalidateQueries({ queryKey: qk.notifications });
        break;
      case "budgets":
        qc.invalidateQueries({ queryKey: ["budgets"] });
        break;
      case "goals":
        qc.invalidateQueries({ queryKey: qk.goals });
        break;
      case "debts":
        qc.invalidateQueries({ queryKey: qk.debts });
        break;
      case "categories":
        qc.invalidateQueries({ queryKey: qk.categories });
        // A flow_role retag changes which transfers count as wealth-building.
        qc.invalidateQueries({ queryKey: qk.wealthBuilding });
        break;
      case "coach_messages":
        qc.invalidateQueries({ queryKey: qk.coachMessages });
        break;
    }
  }
}

// Heartbeat tunables. Cell carriers + NATs silently drop idle TCP
// connections; sending a ping every 25s keeps the socket alive AND
// detects half-closed sockets via missing pong within the timeout.
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_TIMEOUT_MS  = 8_000;

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { status } = useAuth();
  const qc = useQueryClient();
  const wsRef        = useRef<WebSocket | null>(null);
  const attemptRef   = useRef(0);
  const timerRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pongTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Distinct from `cancelled` (effect teardown): set while the app is
    // backgrounded so the socket's onclose does NOT schedule a reconnect.
    // Without this, closing the socket on background triggered the backoff
    // loop, which kept waking the radio while suspended and left a stale
    // socket that defeated the foreground `!wsRef.current` re-open guard.
    let backgrounded = false;

    function clearHeartbeat() {
      if (heartbeatRef.current) { clearInterval(heartbeatRef.current); heartbeatRef.current = null; }
      if (pongTimerRef.current) { clearTimeout(pongTimerRef.current); pongTimerRef.current = null; }
    }

    function startHeartbeat(ws: WebSocket) {
      clearHeartbeat();
      heartbeatRef.current = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try { ws.send(JSON.stringify({ type: "ping", ts: Date.now() })); } catch { /* noop */ }
        // If we don't hear back within timeout, treat as zombie and force-close.
        // The onclose handler will schedule a reconnect.
        if (pongTimerRef.current) clearTimeout(pongTimerRef.current);
        pongTimerRef.current = setTimeout(() => {
          try { ws.close(4000, "heartbeat-timeout"); } catch { /* noop */ }
        }, HEARTBEAT_TIMEOUT_MS);
      }, HEARTBEAT_INTERVAL_MS);
    }

    async function connect() {
      if (cancelled) return;
      try {
        const { token, wsUrl } = await getNotificationToken();
        if (cancelled) return;
        const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
        wsRef.current = ws;

        ws.onopen = () => {
          attemptRef.current = 0;
          startHeartbeat(ws);
        };
        ws.onmessage = (ev) => {
          try {
            const raw = ev.data as string;
            // Server pong → clear the pong-timeout.
            if (raw === "pong" || (raw.startsWith("{") && JSON.parse(raw)?.type === "pong")) {
              if (pongTimerRef.current) { clearTimeout(pongTimerRef.current); pongTimerRef.current = null; }
              return;
            }
            const data = JSON.parse(raw) as InvalidatePayload;
            if (data?.type === "mic:invalidate" && Array.isArray(data.tables)) {
              invalidateForTables(qc, data.tables);
            }
          } catch { /* malformed — ignore */ }
        };
        ws.onclose = () => {
          clearHeartbeat();
          wsRef.current = null;
          // Don't reconnect during teardown OR while backgrounded — a
          // backgrounded reconnect loop drains battery and races the
          // foreground re-open.
          if (cancelled || backgrounded) return;
          // Exponential backoff, capped.
          attemptRef.current += 1;
          const delay = Math.min(30_000, 2_000 * 2 ** (attemptRef.current - 1));
          timerRef.current = setTimeout(connect, delay);
        };
        ws.onerror = () => { /* Let onclose drive reconnect. */ };
      } catch {
        // Token mint failed (likely unauthed) — bail; the auth-change
        // effect below will re-trigger when needed.
      }
    }

    function disconnect() {
      cancelled = true;
      clearHeartbeat();
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      if (wsRef.current) {
        try { wsRef.current.close(); } catch { /* no-op */ }
        wsRef.current = null;
      }
    }

    if (status !== "signed-in") return;

    void connect();

    const onAppState = (next: AppStateStatus) => {
      if (next === "active") {
        // Re-open immediately when the user comes back.
        backgrounded = false;
        if (!wsRef.current) {
          attemptRef.current = 0;
          void connect();
        }
      } else if (next === "background") {
        // Close so iOS doesn't kill us mid-suspend; reopen on resume. Mark
        // backgrounded FIRST so the resulting onclose doesn't reconnect, and
        // cancel any pending backoff timer so the radio stays quiet.
        backgrounded = true;
        if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
        clearHeartbeat();
        if (wsRef.current) { try { wsRef.current.close(); } catch { /* no-op */ } wsRef.current = null; }
      }
    };
    const sub = AppState.addEventListener("change", onAppState);

    return () => {
      sub.remove();
      disconnect();
    };
  }, [status, qc]);

  return <>{children}</>;
}
