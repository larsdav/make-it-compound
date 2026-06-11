/**
 * Canonical auth-resolution helper for /api/* routes.
 *
 * Resolves the caller in priority order:
 *
 *   1. `Authorization: Bearer <jwt>` header  — mobile / native clients
 *      (React Native, future SDK consumers). Verified locally via
 *      verifyAccessTokenString — no network round-trip.
 *
 *   2. Supabase session cookie  — the web app (Next.js client + server
 *      components). Falls back to supabase.auth.getUser() which does the
 *      cookie reassembly and refresh handling.
 *
 * Returning the same `{ id, email }` shape from both paths means call
 * sites don't care which transport the client used.
 *
 * Why not the middleware-style `x-mic-user-id` header trick:
 *   `/api/*` is excluded from the middleware matcher (so webhooks +
 *   cron calls don't pay the cookie-refresh cost on every request). The
 *   header isn't set on API requests, so we always do a real auth check.
 *
 * Usage:
 *
 *     const user = await getApiUser();
 *     if (!user) return apiError(401, "Unauthorized");
 *     // user.id is the verified caller
 */

import { createClient } from "@/lib/auth/server";
import { headers } from "next/headers";
// NOTE: jwt-fast is imported lazily inside getApiUser to avoid pulling
// `jose` (ESM) into Jest's module graph for every test that imports a
// route handler. jose is fine at runtime; only the test loader trips.

export interface ApiUser {
  id:    string;
  email: string;
}

/**
 * Returns the verified Supabase user for the current API request, or null
 * if unauthenticated. Bearer header takes precedence over cookie — a
 * client that sends a valid Bearer token is authoritative.
 */
export async function getApiUser(): Promise<ApiUser | null> {
  // 1. Bearer header path — for mobile / non-browser clients.
  try {
    const h = await headers();
    const auth = h.get("authorization");
    if (auth?.startsWith("Bearer ")) {
      const token = auth.slice("Bearer ".length).trim();
      if (token) {
        const { verifyAccessTokenString } = await import("@/lib/auth/jwt-fast");
        const fast = await verifyAccessTokenString(token);
        if (fast) return { id: fast.id, email: fast.email };
        // Token present but invalid (expired, bad signature, etc.) →
        // do NOT silently fall through to cookie. Refuse so the client
        // surfaces the error and refreshes its token cleanly.
        return null;
      }
    }
  } catch {
    // headers() throws outside a request context — fall through to cookie path.
  }

  // 2. Cookie path — web app.
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  return { id: user.id, email: user.email ?? "" };
}

/**
 * The caller's Supabase session id (`session_id` JWT claim) when the request
 * carries a bearer token; null on the cookie path or when unverifiable.
 * Used by the sessions mirrors to mark/protect the caller's own session.
 */
export async function getApiCallerSid(): Promise<string | null> {
  try {
    const h = await headers();
    const auth = h.get("authorization");
    if (!auth?.startsWith("Bearer ")) return null;
    const { verifyAccessTokenString } = await import("@/lib/auth/jwt-fast");
    const fast = await verifyAccessTokenString(auth.slice("Bearer ".length).trim());
    return fast?.sid ?? null;
  } catch {
    return null;
  }
}
