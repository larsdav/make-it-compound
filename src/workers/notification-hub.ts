/**
 * NotificationHub — Durable Object that holds live WebSocket connections
 * for a single user and pushes incoming notifications to all of them.
 *
 * Why a DO instead of SSE polling?
 *   • Push, not pull. Zero load on D1 for clients sitting idle.
 *   • Hibernating WebSockets — Cloudflare keeps the socket alive at $0
 *     CPU while idle; the DO only spends CPU on real events.
 *   • One DO per user (keyed by idFromName(userId)) — scales horizontally,
 *     no shared state to coordinate.
 *   • Bidirectional: clients can also send a `mark_read` over the same
 *     socket without a separate HTTP round-trip.
 *
 * Wire-up:
 *   • Client opens `wss://<consumer>/ws/notify?token=<short-lived-jwt>`
 *   • Consumer worker verifies the token, derives userId, routes to
 *     this DO via `env.NOTIFICATION_HUB.get(idFromName(userId))`.
 *   • Server-side `notify()` (in the main app) writes to D1 AND fetches
 *     the consumer worker's `/__notify-internal` endpoint with the new
 *     notification, which forwards into the right DO instance.
 */

import type {
  DurableObjectState,
  DurableObjectStorage,
  WebSocket,
} from "@cloudflare/workers-types";

// WebSocketPair is a Workers runtime global. lib.dom doesn't declare it.
declare const WebSocketPair: {
  new (): { 0: WebSocket; 1: WebSocket };
};

interface OutgoingMessage {
  type: "notification" | "mark_read" | "dismiss" | "ping" | "invalidate" | "session_nav";
  payload?: unknown;
}

interface IncomingMessage {
  type: "mark_read" | "dismiss" | "subscribe";
  id?: string;
}

export class NotificationHub {
  private readonly state: DurableObjectState;
  private readonly storage: DurableObjectStorage;
  /** Live websockets attached to this user. */
  private readonly sockets = new Set<WebSocket>();

  constructor(state: DurableObjectState) {
    this.state = state;
    this.storage = state.storage;

    // Re-attach hibernated sockets after a DO eviction. Without this every
    // hibernated connection would silently disappear.
    for (const ws of state.getWebSockets()) {
      this.sockets.add(ws);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // ── Internal push from the consumer worker (server-side notify) ────────
    if (url.pathname === "/push" && request.method === "POST") {
      const body = await request.json().catch(() => null) as {
        notification?: unknown;
      } | null;
      if (!body?.notification) {
        return new Response("missing notification", { status: 400 });
      }
      this.broadcast({ type: "notification", payload: body.notification });
      return new Response("ok");
    }

    // ── Live UI invalidation ────────────────────────────────────────────────
    // Server-side mutation paths (Plaid sync, Paddle webhook, etc.) call
    // pushInvalidate(userId, tables) which lands here. Broadcasting tells
    // every live socket for the user to nudge router.refresh().
    if (url.pathname === "/invalidate" && request.method === "POST") {
      const body = await request.json().catch(() => null) as {
        invalidate?: { tables: string[] };
      } | null;
      if (!body?.invalidate?.tables?.length) {
        return new Response("missing invalidate.tables", { status: 400 });
      }
      this.broadcast({ type: "invalidate", payload: { tables: body.invalidate.tables } });
      return new Response("ok");
    }

    // ── Live session navigation (coach → client, 2026-06-12) ───────────────
    // A coach in session mode directs the client's open app to a screen.
    // View-state only — never data; the coach zone stays read-only.
    if (url.pathname === "/session-nav" && request.method === "POST") {
      const body = await request.json().catch(() => null) as {
        sessionNav?: { path: string; coachName: string | null };
      } | null;
      if (!body?.sessionNav?.path) {
        return new Response("missing sessionNav.path", { status: 400 });
      }
      this.broadcast({ type: "session_nav", payload: body.sessionNav });
      return new Response("ok");
    }

    // ── Client WebSocket upgrade ───────────────────────────────────────────
    if (url.pathname === "/connect") {
      const upgradeHeader = request.headers.get("Upgrade");
      if (upgradeHeader !== "websocket") {
        return new Response("Expected websocket upgrade", { status: 426 });
      }
      const pair = new WebSocketPair();
      // Indexed access keeps the types narrow — Object.values widens both
      // members to `WebSocket | undefined`.
      const client = pair[0];
      const server = pair[1];

      // Use the hibernation API — `acceptWebSocket` lets the DO offload
      // CPU/memory between events. CF wakes us up on inbound messages.
      this.state.acceptWebSocket(server);
      this.sockets.add(server);

      // Optional onboarding ping so the client can confirm the channel.
      server.send(JSON.stringify({ type: "ping", payload: { ok: true } } satisfies OutgoingMessage));

      // `webSocket` is a Workers-runtime extension to ResponseInit and not
      // declared in lib.dom — cast through unknown.
      return new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit);
    }

    return new Response("not found", { status: 404 });
  }

  /** Called by the runtime when a hibernated socket receives a message. */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let parsed: IncomingMessage;
    try {
      parsed = JSON.parse(message) as IncomingMessage;
    } catch {
      return;
    }

    // Currently we just echo state changes back to all sockets — the
    // authoritative DB write happens via the existing HTTP routes that the
    // client also calls (markRead/dismiss). This DO never writes to D1.
    if (parsed.type === "mark_read" || parsed.type === "dismiss") {
      this.broadcast({ type: parsed.type, payload: { id: parsed.id } });
    }
  }

  webSocketClose(ws: WebSocket): void {
    this.sockets.delete(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.sockets.delete(ws);
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  private broadcast(msg: OutgoingMessage): void {
    const json = JSON.stringify(msg);
    for (const ws of this.sockets) {
      try {
        ws.send(json);
      } catch {
        this.sockets.delete(ws);
      }
    }
  }
}
