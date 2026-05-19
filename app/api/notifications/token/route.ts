/**
 * GET /api/notifications/token
 *
 * Returns a short-lived JWT the browser uses to open the notification
 * WebSocket on the consumer worker. Auth is the existing Supabase session;
 * the token's `sub` is the user id so the consumer's WS upgrade routes
 * straight to the matching NotificationHub Durable Object.
 *
 * Token lifetime: 60 seconds. Browser asks for a new one before each
 * connect / reconnect. Short enough that leaking it via a Sentry trace
 * or browser-extension snoop is effectively harmless.
 */

import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { createClient } from "@/lib/auth/server";

const TOKEN_TTL_SECONDS = 60;

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const secret = process.env.SUPABASE_JWT_SECRET;
  const consumerUrl = process.env.CONSUMER_WORKER_URL;
  if (!secret || !consumerUrl) {
    return NextResponse.json({ error: "Notifications not configured" }, { status: 503 });
  }

  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(new TextEncoder().encode(secret));

  // The browser builds the URL itself: `${wsUrl}?token=${token}`.
  // We hand back the WS-protocol URL so the client doesn't have to know
  // anything about the consumer worker's hostname.
  const wsUrl = consumerUrl.replace(/^http/, "ws").replace(/\/$/, "") + "/ws/notify";

  return NextResponse.json({
    token,
    wsUrl,
    expiresInSeconds: TOKEN_TTL_SECONDS,
  });
}
