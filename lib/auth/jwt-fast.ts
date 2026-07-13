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

import { jwtVerify, createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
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
  // Authentication-method references — Supabase records each method the
  // session has passed with a unix-seconds timestamp. The step-up route
  // reads the `totp` entry to prove "MFA passed recently" over bearer.
  amr?:        Array<{ method: string; timestamp: number }>;
}

export interface FastUser {
  id:    string;
  email: string;
  aal:   "aal1" | "aal2";
  sid:   string | null;
  /** Auth-method references from the token (method + unix-seconds ts). */
  amr:   Array<{ method: string; timestamp: number }>;
}

const NEAR_EXPIRY_SECONDS = 30;

/**
 * Decode the `aal` claim from a JWT locally — NO signature check, NO network.
 * Only for callers that already hold a verified or freshly-refreshed session
 * (e.g. middleware's slow path after getUser()) and need just the claim value.
 * Never use this to establish identity. (lib/auth/api-user.ts keeps a private
 * copy with the same shape — keep them in sync.)
 */
export function decodeAalClaim(jwt: string): "aal1" | "aal2" | undefined {
  try {
    const payload = jwt.split(".")[1];
    if (!payload) return undefined;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const aal = (JSON.parse(json) as { aal?: string }).aal;
    return aal === "aal2" ? "aal2" : aal === "aal1" ? "aal1" : undefined;
  } catch {
    return undefined;
  }
}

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
 * Remote JWKS resolver for the project's *asymmetric* signing keys.
 *
 * Supabase projects now default to ECC (ES256) JWT signing keys instead of
 * the legacy shared HS256 secret — the active key is published at
 * `<project>/auth/v1/.well-known/jwks.json`. `createRemoteJWKSet` fetches +
 * caches the key set in module memory (and transparently refetches when it
 * sees an unknown `kid`), so after the first request this stays a local,
 * round-trip-free verification on the happy path.
 */
let jwks: JWTVerifyGetKey | null = null;
function getJwks(): JWTVerifyGetKey | null {
  if (jwks) return jwks;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return null;
  jwks = createRemoteJWKSet(
    new URL(`${url.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`),
  );
  return jwks;
}

/**
 * Verify a raw JWT string. Used by both the cookie path (middleware) and
 * the Bearer-header path (mobile / API clients). Returns the user on
 * success; null on any failure.
 *
 * Tries the asymmetric (ES256) JWKS first — that's what current Supabase
 * sessions are signed with — then falls back to the legacy HS256 shared
 * secret so older tokens (and projects not yet migrated) keep verifying.
 *
 * The audience is pinned to "authenticated" so ONLY end-user access tokens
 * are accepted. The Supabase anon + service_role API keys are also JWTs
 * signed by the project; they carry `role`/`ref` but a different (or absent)
 * `aud`, so the pin stops a leaked anon/service key from satisfying the
 * signature check. `iss` is intentionally left unpinned so a project move
 * doesn't break verification.
 */
export async function verifyAccessTokenString(token: string): Promise<FastUser | null> {
  if (!token) return null;

  let claims: SupabaseAccessTokenClaims | null = null;

  // 1. Asymmetric (ES256/RS256) via JWKS — the default for current projects.
  const resolver = getJwks();
  if (resolver) {
    try {
      const { payload } = await jwtVerify(token, resolver, {
        algorithms: ["ES256", "RS256"],
        audience:   "authenticated",
      });
      claims = payload as unknown as SupabaseAccessTokenClaims;
    } catch {
      claims = null;
    }
  }

  // 2. Legacy HS256 shared secret — fallback for un-migrated projects / old tokens.
  if (!claims) {
    const key = getSecretKey();
    if (!key) return null;
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: ["HS256"],
        audience:   "authenticated",
      });
      claims = payload as unknown as SupabaseAccessTokenClaims;
    } catch {
      return null;
    }
  }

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
    amr:   Array.isArray(claims.amr) ? claims.amr : [],
  };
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
