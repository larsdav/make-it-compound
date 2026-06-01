/**
 * Fast Supabase JWT verification — local signature check instead of an
 * HTTP round-trip to Supabase's /auth/v1/user endpoint.
 *
 * Why this exists:
 *   Every authenticated request hits middleware, which previously called
 *   `supabase.auth.getUser()` to resolve the current user. That endpoint
 *   is a network call to Supabase (~30-80ms typical, more on cold paths).
 *   Verifying the JWT locally with the project's JWT secret eliminates
 *   the round-trip entirely on the happy path.
 *
 * What we trade away:
 *   Server-side revocation visibility. If Supabase invalidates a session
 *   (admin force-logout, password change, MFA enroll), this verifier
 *   keeps accepting the old token until it expires (1h default). For
 *   security-sensitive operations (account deletion, admin actions)
 *   the original `supabase.auth.getUser()` path should still be used.
 *
 * Failure modes — fall back to Supabase:
 *   - No SUPABASE_JWT_SECRET configured
 *   - Token missing, malformed, or signature invalid
 *   - Token expired or near-expiry (we treat <30s as expired so the
 *     refresh flow has time to kick in)
 *   - Any unexpected error parsing the cookie
 */

import { jwtVerify } from "jose";
import type { NextRequest } from "next/server";

interface SupabaseAccessTokenClaims {
  sub:         string;
  email?:      string;
  aal?:        "aal1" | "aal2";
  exp?:        number;
  // Refresh-token id. Supabase calls it `session_id` in the JWT payload
  // but the underlying refresh-token row is keyed off this. We use it as
  // the join key between Supabase's auth.sessions and our active_sessions
  // mirror in D1.
  session_id?: string;
}

export interface FastUser {
  id:    string;
  email: string;
  aal:   "aal1" | "aal2";
  sid:   string | null;
}

const NEAR_EXPIRY_SECONDS = 30;

/**
 * Read the Supabase access token from the request cookies. @supabase/ssr
 * stores the session as a JSON blob (sometimes split across .0/.1 cookies
 * when over the size limit). We re-assemble and pull access_token.
 */
function readAccessToken(req: NextRequest): string | null {
  // The cookie name pattern is `sb-<project-ref>-auth-token` (+ optional
  // `.N` suffix for chunking). Iterate the cookie jar and pick the matching
  // pieces. No env var read here — we discover by suffix.
  const chunks: Record<number, string> = {};
  let single: string | null = null;

  for (const c of req.cookies.getAll()) {
    if (!c.name.endsWith("-auth-token") && !c.name.match(/-auth-token\.\d+$/)) continue;
    const m = c.name.match(/-auth-token\.(\d+)$/);
    if (m) {
      chunks[Number(m[1])] = c.value;
    } else if (c.name.endsWith("-auth-token")) {
      single = c.value;
    }
  }

  const raw = single ?? (Object.keys(chunks).length
    ? Object.keys(chunks).sort((a, b) => Number(a) - Number(b)).map((k) => chunks[Number(k)]).join("")
    : null);
  if (!raw) return null;

  // @supabase/ssr writes either:
  //   - a base64url-prefixed JSON ("base64-<b64>") on newer versions
  //   - a plain JSON string with the session object
  let json: string;
  try {
    if (raw.startsWith("base64-")) {
      const b64 = raw.slice(7);
      // atob handles standard base64; supabase uses url-safe variant
      const std = b64.replace(/-/g, "+").replace(/_/g, "/");
      json = atob(std);
    } else {
      json = decodeURIComponent(raw);
    }
  } catch {
    return null;
  }

  try {
    const obj = JSON.parse(json) as { access_token?: string };
    return obj.access_token ?? null;
  } catch {
    return null;
  }
}

let cachedKey: Uint8Array | null = null;
function getSecretKey(): Uint8Array | null {
  if (cachedKey) return cachedKey;
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) return null;
  cachedKey = new TextEncoder().encode(secret);
  return cachedKey;
}

/**
 * Verify a raw JWT string. Used by both the cookie path (middleware) and
 * the Bearer-header path (mobile / API clients). Returns the user on
 * success; null on any failure.
 */
export async function verifyAccessTokenString(token: string): Promise<FastUser | null> {
  const key = getSecretKey();
  if (!key) return null;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      // Pin the audience to "authenticated" so ONLY end-user access tokens are
      // accepted. The Supabase anon + service_role API keys are also HS256 JWTs
      // signed with this same secret; they carry `role`/`ref` but a different
      // (or absent) `aud`, so without this pin a leaked anon/service key — or
      // any future token type minted from the project secret — would otherwise
      // satisfy the signature check. `iss` is intentionally left unpinned so a
      // project move doesn't break verification.
      audience: "authenticated",
    });
    const claims = payload as unknown as SupabaseAccessTokenClaims;

    if (!claims.sub) return null;
    if (claims.exp && claims.exp - Math.floor(Date.now() / 1000) < NEAR_EXPIRY_SECONDS) {
      // Near expiry — let the Supabase client take over so it can refresh.
      return null;
    }

    return {
      id:    claims.sub,
      email: claims.email ?? "",
      aal:   claims.aal ?? "aal1",
      sid:   claims.session_id ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Cookie-based verification (middleware path). Reads + reassembles the
 * Supabase session cookie, extracts access_token, and verifies it.
 */
export async function verifyAccessTokenFast(req: NextRequest): Promise<FastUser | null> {
  const token = readAccessToken(req);
  if (!token) return null;
  return verifyAccessTokenString(token);
}
