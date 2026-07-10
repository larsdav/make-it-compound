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
 * ── Server-side MFA gate (2026-07-08, closes the bearer-surface MFA gap) ──
 *   The web app is aal2-gated by middleware before any /app page renders;
 *   mobile is aal2-gated client-side before any data screen renders. The
 *   REST surface was the one transport with NO server-side assurance check,
 *   so a first-factor-only (aal1) token — from a stolen password or phished
 *   magic link against the public anon key — could read every /api/* resource
 *   despite the account having mandatory TOTP enrolled. getApiUser now mirrors
 *   the web middleware's rule (block when the caller HAS a verified factor but
 *   is only aal1) for every data route. See `assertApiMfa` below and
 *   specs/auth-and-sessions.md / specs/security.md.
 *
 * Usage:
 *
 *     const user = await getApiUser();
 *     if (!user) return apiError(401, "Unauthorized");
 *     // user.id is the verified caller, at aal2 (or a factorless account)
 *
 *   Routes that legitimately serve a pre-challenge aal1 caller (the MFA
 *   challenge/enroll/step-up/recovery surfaces) pass `{ allowAal1: true }`.
 *   The set of such routes is frozen by
 *   __tests__/security/api-mfa-gate.test.ts.
 */

import { createClient } from "@/lib/auth/server";
import { headers, cookies } from "next/headers";
import { logger } from "@/lib/log";
// NOTE: jwt-fast is imported lazily inside getApiUser to avoid pulling
// `jose` (ESM) into Jest's module graph for every test that imports a
// route handler. jose is fine at runtime; only the test loader trips.

const log = logger.child({ module: "auth.api-user" });

export interface ApiUser {
  id:    string;
  email: string;
}

export interface GetApiUserOptions {
  /**
   * Skip the /api MFA gate for a route that legitimately serves an aal1
   * (pre-MFA-challenge) caller — e.g. an MFA challenge/enroll/step-up/recovery
   * surface. EVERY data route must leave this false. The allowlist of routes
   * permitted to set it is frozen by __tests__/security/api-mfa-gate.test.ts.
   */
  allowAal1?: boolean;
}

type Aal = "aal1" | "aal2";

/**
 * The /api MFA gate's rollout phase, from `MFA_API_ENFORCEMENT`:
 *   - "off"     (default): gate is fully inert — no enrollment lookup, no log.
 *   - "log":    Phase 0 — compute the verdict and log a would-block, but never
 *               deny (observe real aal1 traffic before enforcing).
 *   - "enforce": Phase 1 — deny an enrolled aal1 caller on a data route.
 * Any unrecognized value is treated as "off" (fail-safe: never block on a typo).
 */
function mfaGateMode(): "off" | "log" | "enforce" {
  const v = (process.env.MFA_API_ENFORCEMENT ?? "").trim().toLowerCase();
  return v === "enforce" || v === "log" ? v : "off";
}

/** Decode the `aal` claim from a JWT locally (no signature check, no network) —
 *  the token was already signature-verified by getUser()/verifyAccessTokenString
 *  upstream; here we only need the claim value. */
function decodeAalClaim(jwt: string): Aal | undefined {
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
 * Read + reassemble the Supabase access-token JWT out of the request's
 * `sb-*-auth-token` cookie(s) (possibly `.0`/`.1`-chunked when over the size
 * limit). A minimal, request-object-agnostic re-implementation of
 * jwt-fast.ts's `readAccessToken` — that helper takes a `NextRequest`
 * (middleware's cookie jar), but a Route Handler has no request object to
 * read `req.cookies` from; `next/headers`' `cookies()` is the Route Handler
 * equivalent and exposes the same `{name, value}[]` shape via `.getAll()`.
 * Duplicated rather than exported off jwt-fast.ts (out of scope here) — keep
 * the two in sync if the cookie format ever changes.
 */
function readAccessTokenFromCookieList(all: Array<{ name: string; value: string }>): string | null {
  const chunks: Record<number, string> = {};
  let single: string | null = null;

  for (const c of all) {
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

  let json: string;
  try {
    if (raw.startsWith("base64-")) {
      const b64 = raw.slice(7);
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

interface Resolved {
  user:      ApiUser;
  aal:       Aal;
  /** Enrollment known cheaply from the cookie-path getUser() `factors`; null on
   *  the bearer path (the token doesn't carry it → resolve via the KV cache).
   *  Also null on the cookie LOCAL-VERIFY fast path (below) — the JWT carries
   *  `aal`/`amr` but not the enrolled-factors list, so it resolves via the
   *  same KV cache as the bearer path. */
  enrolled:  boolean | null;
  transport: "bearer" | "cookie";
}

/** Identity + assurance level, or null if unauthenticated. Preserves the
 *  bearer-wins / bad-bearer-does-not-fall-through contract exactly. */
async function resolveApiIdentity(): Promise<Resolved | null> {
  // 1. Bearer header path — for mobile / non-browser clients.
  try {
    const h = await headers();
    const auth = h.get("authorization");
    if (auth?.startsWith("Bearer ")) {
      const token = auth.slice("Bearer ".length).trim();
      if (token) {
        const { verifyAccessTokenString } = await import("@/lib/auth/jwt-fast");
        const fast = await verifyAccessTokenString(token);
        // Token present but invalid (expired, bad signature, etc.) → do NOT
        // silently fall through to cookie. Refuse so the client surfaces the
        // error and refreshes its token cleanly.
        if (!fast) return null;
        return {
          user:      { id: fast.id, email: fast.email },
          aal:       fast.aal === "aal2" ? "aal2" : "aal1",
          enrolled:  null,
          transport: "bearer",
        };
      }
    }
  } catch {
    // headers() throws outside a request context — fall through to cookie path.
  }

  // 2. Cookie path — web app. Local-verify first (mirrors middleware.ts's
  // verifyAccessTokenFast): read + reassemble the sb-*-auth-token cookie and
  // verify it locally — no Supabase network round trip (~30-80ms saved on
  // the happy path). Falls back to the network path below on ANY failure:
  // missing/malformed cookie, expired/near-expiry token, bad signature, or
  // cookies() throwing outside a request scope. The fallback also covers
  // token refresh, which local verification can never do.
  try {
    const cookieStore = await cookies();
    const token = readAccessTokenFromCookieList(cookieStore.getAll());
    if (token) {
      const { verifyAccessTokenString } = await import("@/lib/auth/jwt-fast");
      const fast = await verifyAccessTokenString(token);
      if (fast) {
        return {
          user:      { id: fast.id, email: fast.email },
          aal:       fast.aal === "aal2" ? "aal2" : "aal1",
          // Enrollment isn't a JWT claim (only aal/amr are) — the getUser()
          // path below gets it for free off the returned user's `factors`,
          // but local verification has no equivalent. Leave it null so
          // getApiUser's aal1 branch resolves it via the KV-cached
          // isMfaEnrolled lookup, exactly like the bearer path.
          enrolled:  null,
          transport: "cookie",
        };
      }
    }
  } catch {
    // cookies() threw outside a request context, or the token was present
    // but unverifiable — fall through to the network path.
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  // aal from the local session token (cheap; getSession reads the cookie, no
  // network); enrolled straight off the user object getUser() already returned.
  let aal: Aal = "aal1";
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token && decodeAalClaim(session.access_token) === "aal2") aal = "aal2";
  } catch {
    // Can't read the session token → treat as aal1; the enrolled check below
    // (and fail-open) governs whether that actually blocks anything.
  }
  const factors = (user as { factors?: Array<{ status?: string; factor_type?: string }> }).factors;
  const enrolled = Array.isArray(factors)
    ? factors.some((f) => f.factor_type === "totp" && f.status === "verified")
    : null;

  return { user: { id: user.id, email: user.email ?? "" }, aal, enrolled, transport: "cookie" };
}

/**
 * Returns the verified Supabase user for the current API request, or null if
 * unauthenticated OR blocked by the /api MFA gate in enforce mode. Bearer
 * header takes precedence over cookie — a client that sends a valid Bearer
 * token is authoritative.
 *
 * On an MFA block the return is `null`, so every existing call site
 * (`if (!user) return unauthorized()`) denies with its normal 401 — the fix
 * needs no per-route change. The block is distinguished in logs
 * (`mfa_api_blocked`), and mobile never reaches a data route at aal1 (its
 * layout redirects to the challenge screen first), so no client change is
 * required for correct UX.
 */
export async function getApiUser(opts: GetApiUserOptions = {}): Promise<ApiUser | null> {
  const resolved = await resolveApiIdentity();
  if (!resolved) return null;

  const mode = mfaGateMode();
  // Fast, allocation-free exits for the overwhelmingly common cases: gate off,
  // a carve-out route, or an already-aal2 caller (every compliant web + mobile
  // session). No enrollment lookup happens on any of these paths.
  if (mode === "off" || opts.allowAal1 || resolved.aal === "aal2") {
    return resolved.user;
  }

  // aal1, non-carve-out, gate active. Determine enrollment.
  let enrolled: boolean;
  try {
    if (resolved.enrolled !== null) {
      enrolled = resolved.enrolled; // cookie path — free off getUser()
    } else {
      const { getEnvAsync } = await import("@/lib/cf-context");
      const { isMfaEnrolled } = await import("@/lib/auth/mfa-enrollment-cache");
      const env = await getEnvAsync();
      enrolled = await isMfaEnrolled(env.KV_CACHE, resolved.user.id);
    }
  } catch (err) {
    // Fail-open: never deny because the enrollment lookup couldn't run — the
    // identity is already verified. Matches the web gate's transient-failure
    // posture (middleware fails the sub/onboarding gates OPEN too).
    log.warn("mfa_gate_lookup_failed", { userId: resolved.user.id, transport: resolved.transport, err });
    return resolved.user;
  }

  // A legitimately factorless account is aal1 by design — allow (identical to
  // the web middleware, which only blocks when nextLevel === "aal2").
  if (!enrolled) return resolved.user;

  // Enrolled but presenting aal1 on a data route — the exact gap this closes.
  if (mode === "enforce") {
    log.warn("mfa_api_blocked", { userId: resolved.user.id, transport: resolved.transport });
    return null;
  }
  log.warn("mfa_api_would_block", { userId: resolved.user.id, transport: resolved.transport });
  return resolved.user;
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
