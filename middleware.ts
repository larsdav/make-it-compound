import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { D1Database } from "@cloudflare/workers-types";
import { rateLimit } from "@/lib/rate-limit";
import { AUTH_RATE_LIMIT_WINDOW_MS } from "@/lib/constants";
import { gateForApp, isPathAlwaysAllowed } from "@/schemas/domain/subscription";
import { getStaleLegalDocs } from "@/lib/legal/reaccept";
import { verifyAccessTokenFast, decodeAalClaim } from "@/lib/auth/jwt-fast";
import { isMfaEnrolled } from "@/lib/auth/mfa-enrollment-cache";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import type { CompoundEnv } from "@/lib/db/env";
import { buildCsp, buildMarketingCsp, isMarketingCspPath } from "@/lib/csp";
import { timingSafeEqualStr } from "@/lib/crypto";
import { logger } from "@/lib/log";

const log = logger.child({ module: "middleware" });

// Per-isolate flag: once we've confirmed maintenance mode is OFF, skip the KV
// round-trip on every subsequent request in this isolate's lifetime. Flips back
// to false when maintenance IS active (so the 503 page is served immediately on
// all requests until the isolate recycles). Reset to false on isolate boot, so
// a new isolate always does one KV check before short-circuiting.
let maintenanceClearInIsolate = false;

/**
 * Runs on every request matched by `config.matcher` below.
 *
 * Responsibilities:
 *  1. Refresh the Supabase auth cookies (so server components see a valid session).
 *  2. Gate /app/*, /coach/* and /admin/* routes:
 *     - /app/*    → any signed-in user
 *     - /coach/*  → role='coach', or the platform admin (role='admin' AND
 *                   email matches ADMIN_EMAIL — isPlatformAdmin)
 *     - /admin/*  → role='admin' AND email matches ADMIN_EMAIL (fail closed
 *                   when unset)
 *
 * Marketing pages, the studio, and auth pages are untouched.
 */
const AUTH_PATHS = ["/auth/callback", "/auth/confirm", "/auth/mfa", "/api/auth/"];

// The static-marketing-zone path classification (which routes get the
// nonce-free marketing CSP vs the per-request-nonce policy) lives in
// lib/csp.ts (isMarketingCspPath) next to the two policy builders, guarded by
// __tests__/lib/csp-marketing-zone.test.ts — a new prerenderable app/(main)
// page must be added to the list there or its scripts are blocked in prod.

/** Sets the CSP response header and the Reporting-Endpoints header that maps
 *  the CSP `report-to` group to our same-origin violation collector.
 *
 *  The CSP carries a per-request `'nonce-<nonce>'` in script-src. Next.js
 *  reads that nonce off the INCOMING request's CSP header and stamps it onto
 *  every framework <script> tag — so the SAME nonce MUST also be set on
 *  `request.headers` upstream (see the top of middleware()) before the
 *  NextResponse.next({ request }) that forwards those headers to the renderer.
 *  Without the request-header copy, the response nonce and the script-tag
 *  nonces diverge and 'strict-dynamic' blocks every chunk.
 *
 *  Pass `nonce: null` for static-marketing-zone responses: they get the
 *  nonce-free marketing CSP so the page stays statically renderable (a nonce'd
 *  response CSP over a statically-cached body would advertise a nonce the
 *  body's script tags don't carry, and strict-dynamic would block every chunk). */
function applyCsp(response: NextResponse, nonce: string | null): NextResponse {
  response.headers.set(
    "Content-Security-Policy",
    nonce === null ? buildMarketingCsp() : buildCsp(nonce),
  );
  response.headers.set("Reporting-Endpoints", 'csp-endpoint="/api/csp-report"');
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // ── Strip spoofable internal headers ─────────────────────────────────────
  // `x-mic-*` headers are an internal channel: middleware stamps the
  // locally-verified user + assurance level so server components can read
  // them via getRequestUser()/headers() instead of re-hitting Supabase.
  // A client could send these on the inbound request to impersonate a user
  // or forge an AAL2 claim (MFA bypass). Delete them up front so a present
  // value can ONLY have come from middleware below — any conditional `set`
  // that doesn't fire leaves the header absent, not attacker-controlled.
  request.headers.delete("x-mic-user-id");
  request.headers.delete("x-mic-user-email");
  request.headers.delete("x-mic-aal");

  // ── Dev environment IP allowlist ────────────────────────────────────────
  // When ENVIRONMENT=development AND DEV_IP_ALLOWLIST is set (comma-
  // separated IPs), only requests from those IPs reach any route. Used
  // to keep dev.makeitcompound.com from being a public sandbox before
  // launch. Allowlist exemptions:
  //   - Plaid/Paddle/Resend webhooks need to be reachable (their IPs
  //     rotate, so we exempt the webhook paths entirely)
  //   - Internal worker-to-worker via MAIN_APP service binding skips
  //     the public DNS, so it never hits middleware
  if (process.env.ENVIRONMENT === "development" && process.env.DEV_IP_ALLOWLIST) {
    const ip = request.headers.get("cf-connecting-ip")
      ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      ?? null;
    const allowed = new Set(
      process.env.DEV_IP_ALLOWLIST.split(",").map((s) => s.trim()).filter(Boolean),
    );
    // Webhook bypass — third-party services must always reach these.
    const isWebhook = pathname.startsWith("/api/webhooks/")
      || pathname === "/api/plaid/webhook";
    if (!isWebhook && (!ip || !allowed.has(ip))) {
      return new NextResponse("Forbidden", { status: 403 });
    }
  }

  // Expose the request pathname to Server Components via headers(). Next 16
  // no longer surfaces x-invoke-path on the CF Workers runtime, so layouts
  // that need to whitelist specific paths (e.g. app/(coach)/layout.tsx)
  // depend on this being set explicitly.
  request.headers.set("x-pathname", pathname);
  // Strip any client-supplied identity/profile headers before any branching.
  // These are server-stamped further down on authenticated portal requests and
  // read via getRequestUser() / getRequestProfile() — which trust them for the
  // verified user id, email, role, and household_id. getRequestUser() only
  // falls back to a real Supabase check when the header is ABSENT, so a
  // spoofed-but-present value would be trusted verbatim. A missed branch (auth
  // user with no profiles row, error path, an unauthenticated non-portal route
  // that renders a server component, future code change) would otherwise let a
  // crafted request impersonate another user or role='admin'. Deletion here
  // makes the trust boundary not depend on every branch remembering to
  // overwrite — the id/email/profile are re-stamped only from the verified
  // session below.
  request.headers.delete("x-mic-user-id");
  request.headers.delete("x-mic-user-email");
  request.headers.delete("x-mic-profile");

  // ── Per-request CSP nonce ────────────────────────────────────────────────
  // Generate one nonce per request and stamp it onto BOTH the forwarded
  // request CSP header (so Next.js stamps it onto every framework <script>,
  // static or dynamic) and the response CSP header (so the browser trusts
  // those tags under 'strict-dynamic'). Setting it here — before any
  // NextResponse.next({ request }) below — guarantees every code path forwards
  // the same nonce the response will advertise. crypto.randomUUID() is
  // available on the Workers runtime; we strip dashes for a compact token.
  //
  // STATIC MARKETING EXCEPTION: the nonce on the REQUEST header is what forces
  // per-request dynamic rendering (Next reads it during render). The static
  // marketing zone (isMarketingCspPath, lib/csp.ts) skips the request-header stamp so
  // those pages can be prerendered/ISR'd; their responses get the nonce-free
  // marketing CSP via applyCsp(response, null) at the marketing short-circuit.
  const isMarketingPage = isMarketingCspPath(pathname);
  const cspNonce = crypto.randomUUID().replace(/-/g, "");
  if (!isMarketingPage) {
    // Forward the full CSP (with nonce) on the request so the App Router
    // renderer extracts the nonce from the script-src directive.
    request.headers.set("Content-Security-Policy", buildCsp(cspNonce));
  }

  // ── /studio production guard ────────────────────────────────────────────
  // SECURITY: /studio is the embedded Sanity Studio. Dev-only. We return
  // 404 (not 403) in production so the route can't be confirmed to exist.
  // Paired with the build-time guard in app/studio/layout.tsx — do not
  // remove either.
  if (pathname === "/studio" || pathname.startsWith("/studio/")) {
    if (process.env.NODE_ENV !== "development") {
      return new NextResponse(null, { status: 404 });
    }
  }

  // Pass through all static/public assets immediately — never run auth on these.
  if (
    pathname === "/manifest.json" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    /\.(?:png|jpg|jpeg|svg|webp|ico|gif|woff|woff2|ttf|otf|eot|pdf|json|xml|txt|csv|xlsx)$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  // ── Signup invite cookies ────────────────────────────────────────────────
  // /signup?invite=<token> and /signup?household_invite=<token> need to
  // persist the token in an HttpOnly cookie so /auth/callback can redeem
  // it after the magic-link round-trip. Server Components (which is what
  // the /signup page is) can't write cookies in Next.js 16, so set them
  // here on the outgoing response instead.
  if (pathname === "/signup") {
    const inviteToken    = request.nextUrl.searchParams.get("invite");
    const householdToken = request.nextUrl.searchParams.get("household_invite");
    if (
      (inviteToken    && /^[a-f0-9]{64}$/i.test(inviteToken)) ||
      (householdToken && /^[a-f0-9]{32}$/i.test(householdToken))
    ) {
      // Forward { request } so the nonce-bearing CSP request header set above
      // reaches the renderer and /signup's scripts get the matching nonce.
      const res = NextResponse.next({ request });
      const opts = {
        httpOnly: true,
        secure:   true,
        sameSite: "lax" as const,
        path:     "/",
        maxAge:   60 * 60, // 1h — covers the magic-link round-trip
      };
      if (inviteToken    && /^[a-f0-9]{64}$/i.test(inviteToken)) {
        res.cookies.set("mic_invite_token", inviteToken, opts);
      }
      if (householdToken && /^[a-f0-9]{32}$/i.test(householdToken)) {
        res.cookies.set("mic_household_invite", householdToken, opts);
      }
      // We intentionally do NOT return here — fall through to the rest of
      // the middleware (CSP, rate limit) so /signup gets the same
      // treatment as any other public page. The cookies have already been
      // written to `res`, which the downstream code keeps mutating.
      // But because the existing flow re-creates `response` on auth paths,
      // we need to copy these cookies onto the final response. Simpler
      // path: just return now since /signup has no auth requirements.
      return applyCsp(res, cspNonce);
    }
  }

  // ── Maintenance gate ─────────────────────────────────────────────────────
  // When KV key `app:maintenance:active` is set, EVERY request returns 503
  // except:
  //   • /api/health           — uptime probes need to keep working
  //   • requests carrying the bypass cookie or `?mic-bypass=<token>` param
  //     matching MAINTENANCE_BYPASS_TOKEN (so the owner can preview)
  // Static-asset paths short-circuit above this block and serve normally.
  const BYPASS_COOKIE = "mic-maintenance-bypass";
  const BYPASS_PARAM  = "mic-bypass";

  const isHealthProbe = pathname === "/api/health" || pathname.startsWith("/api/health/");

  // Precise prefix match — `/coach` and `/coach/*`, NOT `/coaches/*`
  // which is the public marketing surface (/coaches/apply).
  const isAppOrPortalForMaintenance =
    pathname.startsWith("/app") ||
    pathname === "/coach" || pathname.startsWith("/coach/") ||
    pathname.startsWith("/admin");

  // Skip the KV read entirely for marketing pages — they're never gated by
  // maintenance mode. Saves ~5-10ms per marketing request.
  // Additionally, once this isolate has confirmed maintenance is OFF, skip the
  // KV round-trip entirely for subsequent requests (saves ~10ms/req on the hot
  // path). The flag resets to false when maintenance is active so all requests
  // in a live-maintenance window immediately see the 503 page.
  if (!isHealthProbe && isAppOrPortalForMaintenance && !maintenanceClearInIsolate) {
    try {
      const { getCloudflareContext } = await import("@opennextjs/cloudflare");
      const ctx = await getCloudflareContext({ async: true });
      const kv = (ctx.env as unknown as { KV_CACHE?: { get: (k: string) => Promise<string | null> } }).KV_CACHE;
      const flag = kv ? await kv.get("app:maintenance:active") : null;

      if (!flag) {
        // Confirmed off — skip this KV read for the rest of the isolate lifetime.
        maintenanceClearInIsolate = true;
      }

      if (flag) {
        maintenanceClearInIsolate = false; // reset so every request checks while active
        // Bypass via query param — validate against the server-side secret,
        // then set the cookie so subsequent requests pass through silently.
        const expected = process.env.MAINTENANCE_BYPASS_TOKEN;
        const presented = request.nextUrl.searchParams.get(BYPASS_PARAM);
        if (expected && presented && timingSafeEqualStr(presented, expected)) {
          // Strip the query param so the URL bar stays clean.
          const cleanUrl = request.nextUrl.clone();
          cleanUrl.searchParams.delete(BYPASS_PARAM);
          const res = NextResponse.redirect(cleanUrl);
          res.cookies.set(BYPASS_COOKIE, "1", {
            httpOnly: true,
            sameSite: "lax",
            secure: true,
            path: "/",
            maxAge: 60 * 60 * 24, // 24h
          });
          return res;
        }

        // Cookie already set? Let them through to the real handler.
        if (request.cookies.get(BYPASS_COOKIE)?.value === "1") {
          // fall through to the normal middleware below
        } else {
          return new NextResponse(
            "<!doctype html><html><head><title>Maintenance</title><meta name='viewport' content='width=device-width,initial-scale=1'><style>body{font-family:system-ui,sans-serif;background:#FAF8F4;color:#1A1A18;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}div{max-width:480px;text-align:center}h1{font-size:24px;margin:0 0 12px}p{color:#475569;line-height:1.6}</style></head><body><div><h1>Be right back</h1><p>Compound is undergoing scheduled maintenance. We will be back shortly.</p></div></body></html>",
            {
              status: 503,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Retry-After": "300",
                "Cache-Control": "no-store",
              },
            },
          );
        }
      }
    } catch {
      // If we cannot reach KV (e.g. local dev without bindings), let the
      // request through rather than locking out everyone.
    }
  }

  // Best-effort per-isolate throttle on auth endpoints (magic-link callback,
  // MFA verify, MFA enroll, sign-out). This is defense-in-depth ONLY — it
  // resets per cold isolate and is independent per colo, so it does NOT hold a
  // true 10/IP ceiling. The authoritative cross-IP limit on these paths is the
  // Cloudflare rate-limit rule (covers /auth/ + /api/auth/, 10/IP/5min) applied
  // at the edge before the request reaches this Worker (scripts/deploy-cf-security.mjs).
  // The credential-bearing actions (signin/signup/OTP) additionally use the
  // KV-backed limiter in their server actions.
  const isAuthEndpoint = AUTH_PATHS.some(p => pathname.startsWith(p));
  if (isAuthEndpoint) {
    const ip =
      request.headers.get("cf-connecting-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown";
    const result = rateLimit(`auth:ip:${ip}`, 10, AUTH_RATE_LIMIT_WINDOW_MS);
    if (!result.allowed) {
      return new NextResponse("Too many requests", {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil((result.resetAt - Date.now()) / 1000)),
          "Content-Type": "text/plain",
        },
      });
    }
  }

  const isAppRoute   = pathname.startsWith("/app");
  const isAdminRoute = pathname.startsWith("/admin");
  // Precise prefix match — `/coach` and `/coach/*` only. Without the
  // trailing-slash check, `/coaches/apply` (public marketing) would 404
  // for anyone without the coach/admin role.
  const isCoachRoute = pathname === "/coach" || pathname.startsWith("/coach/");

  // ── Public / marketing short-circuit ──────────────────────────────────────
  // Marketing + other public pages never read the session server-side
  // (verified: nothing under app/(main) or the shared marketing layout calls
  // getUser/getRequestUser/getRequestProfile — the auth-aware header is a
  // client component). Returning here BEFORE the Supabase slow-path means:
  //   • no Supabase round-trip on these requests (faster origin render), and
  //   • the response carries no auth Set-Cookie, so it is eligible for the
  //     Cloudflare edge cache (see docs/marketing-edge-cache.md for the Cache
  //     Rule that actually enables HTML caching — CF won't cache HTML by
  //     default even with s-maxage). On a cache fill the full response —
  //     body (with its nonce-stamped script tags) + the matching response
  //     CSP header — is stored together, so a later cache HIT serves a body
  //     and a CSP whose nonce still agree (both came from the same cached
  //     entry). Many users then share that one cached nonce, which is fine:
  //     these pages carry no user data and have no injection surface to
  //     exploit a shared/known nonce.
  // Auth pages (/login, /auth/*) and the auth rate-limited endpoints are
  // excluded so their existing session flow is untouched.
  const isAuthArea =
    pathname === "/login" || pathname.startsWith("/auth/") || isAuthEndpoint;
  if (!isAppRoute && !isAdminRoute && !isCoachRoute && !isAuthArea) {
    // Static marketing pages get the nonce-free CSP (null) so prerendered/ISR
    // bodies stay valid; other public surfaces (/c, /coaches, /r, /checkout,
    // /share, …) keep the per-request nonce policy — see isMarketingCspPath.
    return applyCsp(NextResponse.next({ request }), isMarketingPage ? null : cspNonce);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // If Supabase env vars are not configured, still protect /app, /admin, /coach
  // so unauthenticated users can't slip through to portal pages in production.
  if (!supabaseUrl || !supabaseAnonKey) {
    if (isAppRoute || isAdminRoute || isCoachRoute) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/login";
      redirectUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(redirectUrl);
    }
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });

  // Fast path: verify the Supabase access-token JWT locally with the
  // project's JWT secret. Skips a 30-80 ms round-trip to Supabase on every
  // request. Returns null when the token is missing, expired, near-expiry,
  // or otherwise unverifiable — the slow path below handles those cases
  // (including refresh).
  const fast = await verifyAccessTokenFast(request);
  let user: { id: string; email?: string | null } | null = fast
    ? { id: fast.id, email: fast.email }
    : null;
  const aalCurrentIsAal2 = fast?.aal === "aal2";

  // Slow path — fall back to the Supabase client. Also the only path that
  // refreshes expiring sessions, so it MUST run when fast verification
  // misses. We lazily construct the client only when needed.
  let supabase: ReturnType<typeof createServerClient> | null = null;
  function ensureSupabase() {
    if (supabase) return supabase;
    supabase = createServerClient(supabaseUrl!, supabaseAnonKey!, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    });
    return supabase;
  }

  // CRITICAL: do NOT run the slow-path Supabase getUser() on the magic-link
  // entry routes. The SDK's storage-consistency pass during that call writes
  // empty values into our setAll for cookies the SDK considers "stale" —
  // including the PKCE code-verifier the route handler is about to need.
  // The verifier arrives intact, gets clobbered to "" by middleware, and
  // exchangeCodeForSession then fails with pkce_code_verifier_not_found.
  // Both /auth/callback (PKCE) and /auth/confirm (token-hash) mint their own
  // session in the route handler; neither needs middleware to pre-verify.
  const isCallbackRoute = pathname === "/auth/callback" || pathname === "/auth/confirm";
  // Verified factor list from the slow-path getUser() — the Auth server
  // returns it on the user object for free, so the MFA gate below never needs
  // a separate enrollment lookup on this path. Stays null on the fast path.
  let slowUserFactors: Array<{ factor_type?: string; status?: string }> | null = null;
  if (!user && !isCallbackRoute) {
    const sb = ensureSupabase();
    const { data } = await sb.auth.getUser();
    user = data.user;
    slowUserFactors =
      (data.user as { factors?: Array<{ factor_type?: string; status?: string }> } | null)
        ?.factors ?? null;
  }

  // Stash the verified user in a request header so server components can
  // read it via `getRequestUser()` instead of running `auth.getUser()`
  // again (which is a fresh HTTP round-trip to Supabase). Saves
  // ~100-300ms per navigation.
  if (user) {
    request.headers.set("x-mic-user-id",    user.id);
    request.headers.set("x-mic-user-email", user.email ?? "");
    // Stamp the assurance level from the locally-verified JWT so the
    // /auth/mfa page can decide whether to short-circuit-redirect an
    // already-aal2 user without a fresh getAuthenticatorAssuranceLevel()
    // call. Only set when the fast path produced it; the slow path
    // (token refresh) leaves it unset and the page falls back.
    if (fast) request.headers.set("x-mic-aal", fast.aal);

    // Stamp the mic-theme cookie value as a request header so the root layout
    // can read it server-side and render the correct `dark` class on <html>
    // without a pre-paint inline script. Validated against the allowed set so
    // a tampered cookie value is never forwarded.
    const rawTheme = request.cookies.get("mic-theme")?.value;
    if (rawTheme === "dark" || rawTheme === "light" || rawTheme === "system") {
      request.headers.set("x-mic-theme", rawTheme);
    }

    response = NextResponse.next({ request });

    // Refresh active_sessions.last_active_at for this device. The helper
    // in lib/sessions throttles writes to one per 60s per (user, sid)
    // pair, so this is cheap on the hot path. Fire-and-forget — never
    // block a request on session bookkeeping.
    if (fast?.sid) {
      const ip =
        request.headers.get("cf-connecting-ip") ??
        request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
        null;
      void (async () => {
        try {
          const { getEnvAsync } = await import("@/lib/cf-context");
          const env = await getEnvAsync();
          const { refreshSessionActivity } = await import("@/lib/sessions");
          await refreshSessionActivity(env.DB_CORE, {
            userId:      user!.id,
            supabaseSid: fast.sid,
            ip,
            platform:    "web",
          });
        } catch { /* never break a request on activity bookkeeping */ }
      })();
    }
  }

  if (!isAppRoute && !isAdminRoute && !isCoachRoute) {
    // Auth-area routes (/login, /auth/*) land here after the session
    // refresh above — they need the live session flow, so unlike the
    // marketing short-circuit earlier they are NOT edge-cached. Pure
    // marketing/public routes already returned before the Supabase work.
    return applyCsp(response, cspNonce);
  }

  if (!user) {
    // CF Access auto-signin: when the request carries a verifiable
    // Cf-Access-Jwt-Assertion, hop through /api/auth/cf-access-signin
    // instead of the manual magic-link page. Skips one screen for
    // anyone behind Access (dev only — CF_ACCESS_AUD is unset on prod
    // so the verifier always returns null there).
    const accessJwt = request.headers.get("cf-access-jwt-assertion");
    if (accessJwt && process.env.CF_ACCESS_AUD) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/api/auth/cf-access-signin";
      redirectUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(redirectUrl);
    }
    // Non-enumerable portal surfaces: /admin and /coach must return 404 — not
    // a login redirect — for anonymous callers, so an unauthenticated request
    // can't confirm the route exists. This matches the 404 (not 403) the
    // role gates below already return for authenticated-but-unauthorized
    // callers. /app keeps the login redirect: its existence is expected and
    // the redirect is the intended sign-in UX.
    if (isAdminRoute || isCoachRoute) {
      return new NextResponse("Not found", { status: 404 });
    }
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    redirectUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(redirectUrl);
  }

  // ── Idle session timeout + absolute session lifetime ───────────────────
  // 120-min inactivity timeout + 12h absolute cap on top of Supabase JWT
  // expiry — required for SOC2 CC6.1. The check is gated by
  // SESSION_TIMEOUT_SECRET; if unset (dev/test), the check is bypassed.
  // Refreshes the activity cookie on every authenticated portal request
  // while preserving the original issued-at timestamp.
  //
  // The refreshed cookie value is stashed here and written onto the FINAL
  // response just before the return at the bottom — `response` is re-created
  // several times below (profile header stamp, Supabase token refresh), and
  // a cookie set on an earlier instance is silently dropped with it, which
  // used to leave the timeout cookie never persisting on the common path.
  const { checkAndRefreshActivity, ACTIVITY_COOKIE_NAME, COOKIE_MAX_AGE_S } = await import("@/lib/session-timeout");
  let activityCookie: string | undefined;
  {
    // Absolute-cap anchor (AUTH-2): the session's true sign-in time from the
    // locally-verified JWT's `amr` claims (unix seconds; the earliest entry
    // is the initial sign-in — later entries like a totp step-up don't move
    // it). It survives token refreshes but not a re-authentication, so it is
    // authoritative for the 12h ceiling: deleting the `mic-activity` cookie
    // now re-mints it anchored at this timestamp instead of "now". Null on
    // the slow path (token refresh window etc.) — the check then falls back
    // to the signed cookie's own issued timestamp.
    const amrTimes = (fast?.amr ?? [])
      .map((e) => e.timestamp)
      .filter((t) => Number.isFinite(t) && t > 0);
    const sessionStartMs = amrTimes.length > 0 ? Math.min(...amrTimes) * 1000 : null;
    const activityResult = await checkAndRefreshActivity(
      request.cookies.get(ACTIVITY_COOKIE_NAME)?.value,
      process.env.SESSION_TIMEOUT_SECRET,
      sessionStartMs,
    );
    if (!activityResult.valid && (activityResult.reason === "expired" || activityResult.reason === "max_session")) {
      log.info("session_timeout", { reason: activityResult.reason, userId: user?.id, pathname });
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/login";
      redirectUrl.searchParams.set("next", pathname);
      redirectUrl.searchParams.set("reason", "session_timeout");
      const res = NextResponse.redirect(redirectUrl);
      // Clear the stale cookie so the next request gets a fresh one post-login
      res.cookies.delete(ACTIVITY_COOKIE_NAME);
      return res;
    }
    if (!activityResult.valid && activityResult.reason === "bad_signature") {
      // Tampered or migrated cookie — treat as an expired session and force
      // re-auth. Falling through without redirecting would leave timeout
      // permanently disabled for this user (no valid cookie, no new cookie).
      log.warn("session_cookie_tampered", { userId: user?.id, pathname });
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/login";
      redirectUrl.searchParams.set("next", pathname);
      redirectUrl.searchParams.set("reason", "session_timeout");
      const res = NextResponse.redirect(redirectUrl);
      res.cookies.delete(ACTIVITY_COOKIE_NAME);
      return res;
    }
    // On valid, first request (missing), or a malformed cookie — set/refresh
    // the cookie on the outgoing response (missing/malformed mints are
    // anchored at the session start when known; malformed isn't a security
    // signal, the anchored absolute check already ran above). Skipped
    // silently when newCookie is undefined (SESSION_TIMEOUT_SECRET unset).
    activityCookie = activityResult.newCookie;
  }

  // MFA gate: if the user has enrolled a TOTP factor but hasn't completed the
  // MFA challenge this session, redirect to the verify page.
  // Skip MFA pages themselves to avoid a redirect loop.
  //
  // This block only acts on accounts that HAVE enrolled a factor (the slow path
  // fires only when nextLevel === "aal2"). It is NOT dev-gated: a dev account
  // without MFA is unaffected (the block does nothing), but a dev account that
  // HAS enrolled a factor is still challenged — dev must not be an MFA-bypass
  // path for an already-protected account (security review 2026-06-25). The
  // "don't FORCE enrollment in dev" convenience lives in lib/auth/post-login.ts,
  // which skips only the no-factor → enroll redirect.
  const isMfaRoute = pathname.startsWith("/auth/mfa");
  if (!isMfaRoute && user && !aalCurrentIsAal2) {
    // The signed JWT carries the session's `aal` claim but NOT enrollment, so
    // an aal1 caller needs an enrollment lookup to know whether to challenge.
    // NEVER resolve enrollment via the SDK's getAuthenticatorAssuranceLevel()
    // here: its no-JWT branch reads `session.user.factors` straight off the
    // session COOKIE — client-editable with cookie possession (stripping the
    // factors array would bypass this gate entirely), and its server-side
    // user-proxy logged the "insecure getSession()" warning on every aal1
    // request (the 2026-07-13 log flood).
    if (fast) {
      // Fast path: enrollment via the same KV-cached authoritative lookup the
      // /api MFA gate uses (admin listFactors on miss, busted on every factor
      // write — lib/auth/mfa-enrollment-cache.ts). Fail-OPEN on any error,
      // mirroring that gate: identity is already verified, and an
      // availability blip must never lock users out; the next request
      // re-checks.
      try {
        const { getCloudflareContext } = await import("@opennextjs/cloudflare");
        const ctx = await getCloudflareContext({ async: true });
        const kv = (ctx.env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;
        if (kv && (await isMfaEnrolled(kv, user.id))) {
          const redirectUrl = request.nextUrl.clone();
          redirectUrl.pathname = "/auth/mfa";
          redirectUrl.searchParams.set("next", pathname);
          return NextResponse.redirect(redirectUrl);
        }
      } catch {
        // getCloudflareContext not initialized (dev binding-init race) or the
        // lookup threw — fail open, same as the REST gate.
      }
    } else {
      // Slow path: getUser() above already returned the SERVER-verified user,
      // whose `factors` list is authoritative — no extra lookup needed. The
      // refresh that getUser() performed may have re-minted a token that is
      // aal2 even though the stale pre-refresh JWT failed fast verification,
      // so re-read the claim off the current access token (token string only
      // — never `session.user`, which is what triggers the SDK warning).
      const enrolled = (slowUserFactors ?? []).some(
        (f) => f.factor_type === "totp" && f.status === "verified",
      );
      if (enrolled) {
        let refreshedIsAal2 = false;
        try {
          const { data } = await ensureSupabase().auth.getSession();
          const token = data.session?.access_token;
          if (token) refreshedIsAal2 = decodeAalClaim(token) === "aal2";
        } catch {
          // Unknown level → treat as aal1. Worst case an actually-aal2 user
          // gets one extra hop: /auth/mfa short-circuits them straight back.
        }
        if (!refreshedIsAal2) {
          const redirectUrl = request.nextUrl.clone();
          redirectUrl.pathname = "/auth/mfa";
          redirectUrl.searchParams.set("next", pathname);
          return NextResponse.redirect(redirectUrl);
        }
      }
    }
  }

  // Bundle role + onboarding + deletion checks into one profile query.
  // Skipped for the onboarding page itself (else infinite redirect) and the
  // deletion-scheduled page (so users can reach the cancel flow).
  const isOnboardingRoute        = pathname.startsWith("/app/onboarding");
  const isReacceptRoute          = pathname.startsWith("/app/legal/reaccept");
  const isDeletionScheduledRoute = pathname.startsWith("/auth/deletion-scheduled");
  const needsProfileCheck = isAppRoute || isAdminRoute || isCoachRoute;

  if (needsProfileCheck) {
    // D1 reads via the Cloudflare context. In dev, the OpenNext binding
    // init in next.config.ts is fire-and-forget; a request that lands
    // during that window will throw "getCloudflareContext not initialized".
    // We catch it and let the request continue with null profile/sub so
    // route handlers can render — they'll do their own auth/data checks.
    let profile:      { role: string | null; onboarding_completed_at: string | null; deletion_scheduled_at: string | null; full_name: string | null; preferred_timezone: string | null; avatar_r2_key: string | null; household_id: string | null; terms_version: string | null; privacy_version: string | null; coach_agreement_version: string | null } | null = null;
    let subscription: { status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null; current_period_ends_at?: string | null; plan_tier?: "base" | "plus" } | null = null;
    // coach_subscriptions row for the same user. Used by gateForApp to
    // grant /app/* access while a coach is paying for the practice
    // platform (Compound is bundled into the coach plan). Only fetched
    // on /app/* — /coach/* uses its own subscription check downstream.
    let coachSubscription:
      | { status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null }
      | null = null;
    // Household-owner subscription + membership flag. For a non-owner member,
    // gateForApp grants /app/* access while the owner's sub is active/trialing
    // (household bundling). Owners and solo users leave these null/false.
    let householdOwnerSub:
      | { status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null; plan_tier?: "base" | "plus" }
      | null = null;
    let isHouseholdMember = false;
    // Coach-sponsored seat coverage (sponsored_seats, migration 0100). A
    // covered client passes the gate without their own consumer sub; a
    // previously-sponsored client whose seat ended routes to
    // /app/sponsorship-ended instead of /pricing.
    let sponsorCovered    = false;
    let isSponsoredClient = false;
    // Distinguishes "profile genuinely null" (new row, etc.) from "the lookup
    // threw" (D1 blip, binding race). The onboarding/sub/coach/admin gates
    // below must fail OPEN on a thrown lookup — otherwise a transient D1 error
    // bounces a fully-onboarded user back into the onboarding wizard, redirects
    // a paying subscriber to /app/settings/billing (gateForApp(null) DENIES
    // with no_subscription — it does NOT treat null as allow), or 404s a real
    // coach, all mid-session. Only the legal-reaccept gate is naturally safe
    // (getStaleLegalDocs treats a null/missing profile as "not stale"), so
    // every redirect-style gate carries a !profileLookupFailed guard.
    let profileLookupFailed = false;
    try {
      const { getCloudflareContext } = await import("@opennextjs/cloudflare");
      const ctx = await getCloudflareContext({ async: true });
      const env = ctx.env as unknown as { DB_CORE: D1Database; KV_CACHE: import("@cloudflare/workers-types").KVNamespace };

      // Try the 5-min KV cache for subscription gate rows first. Profile is
      // never cached — it's used to drive header-stamped state on every
      // request, and onboarding/deletion bits change synchronously with
      // user action so cache invalidation is messier than it's worth.
      const { getCachedGateRows, setCachedGateRows, getCachedProfile, setCachedProfile } = await import("@/lib/subscription");
      const [cachedProfile, cachedGate] = await Promise.all([
        getCachedProfile(env.KV_CACHE, user.id),
        getCachedGateRows(env.KV_CACHE, user.id),
      ]);

      type ProfileShape = {
        role: string | null;
        onboarding_completed_at: string | null;
        deletion_scheduled_at: string | null;
        full_name: string | null;
        preferred_timezone: string | null;
        avatar_r2_key: string | null;
        household_id: string | null;
        terms_version: string | null;
        privacy_version: string | null;
        coach_agreement_version: string | null;
      };

      // Profile: served from the 5-min KV cache when present, else a single
      // indexed read. The common-read shape is stamped onto x-mic-profile
      // below so /app/* pages don't re-fetch these columns. Kept in the same
      // Promise.all as the gate reads so a double cache-miss is still one
      // round-trip. Gate-relevant writes bust this key via
      // invalidateProfileCache(); onboarding is also cookie-guarded below.
      const profilePromise: Promise<ProfileShape | null> = cachedProfile
        ? // A pre-feature cached blob may lack the version keys. Coalesce the
          // optional CachedProfile fields to null so the shape satisfies
          // ProfileShape; getStaleLegalDocs treats null as "not stale", so an
          // old cache entry never false-triggers the re-acceptance gate — it
          // simply waits out the 5-min TTL, then reads real versions from D1.
          Promise.resolve({
            ...cachedProfile,
            terms_version:           cachedProfile.terms_version ?? null,
            privacy_version:         cachedProfile.privacy_version ?? null,
            coach_agreement_version: cachedProfile.coach_agreement_version ?? null,
          })
        : env.DB_CORE
            .prepare(
              "SELECT role, onboarding_completed_at, deletion_scheduled_at, " +
              "       full_name, preferred_timezone, avatar_r2_key, household_id, " +
              "       terms_version, privacy_version, coach_agreement_version " +
              "FROM profiles WHERE id = ? LIMIT 1",
            )
            .bind(user.id)
            .first<ProfileShape>();

      // Only hit D1 for sub/coachSub when the KV gate cache missed. The fresh
      // values are written back to KV after the read so the next request
      // in the 5-min window short-circuits the D1 hop entirely.
      const gateReads: Promise<unknown>[] = [];
      if (!cachedGate) {
        gateReads.push(
          env.DB_CORE
            .prepare("SELECT status, trial_ends_at, current_period_ends_at, plan_tier FROM subscriptions WHERE user_id = ? LIMIT 1")
            .bind(user.id)
            .first<{ status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null; current_period_ends_at: string | null; plan_tier: "base" | "plus" }>(),
        );
        if (isAppRoute) {
          gateReads.push(
            env.DB_CORE
              .prepare("SELECT status, trial_ends_at FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
              .bind(user.id)
              .first<{ status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null }>(),
          );
        }
      }

      const [profileResult, ...gateResults] = await Promise.all([profilePromise, ...gateReads]);
      profile = profileResult;

      // Backfill the profile cache on a miss (non-null only — never cache a
      // transient null from a dev binding hiccup).
      if (!cachedProfile && profile) {
        void setCachedProfile(env.KV_CACHE, user.id, profile);
      }
      // Stamp the profile shape on the request so server components can
      // pick it up via getRequestProfile() and skip a per-page round-trip.
      // Keep the payload compact — header size limit is generous but we're
      // adding to every authenticated portal request.
      if (profile) {
        request.headers.set(
          "x-mic-profile",
          JSON.stringify({
            r:  profile.role ?? null,
            tz: profile.preferred_timezone ?? null,
            fn: profile.full_name ?? null,
            av: profile.avatar_r2_key ?? null,
            hh: profile.household_id ?? null,
          }),
        );
        response = NextResponse.next({ request });
      }
      if (cachedGate) {
        subscription      = cachedGate.sub;
        coachSubscription = cachedGate.coachSub;
        householdOwnerSub = cachedGate.householdOwnerSub ?? null;
        isHouseholdMember = cachedGate.isHouseholdMember ?? false;
        sponsorCovered    = cachedGate.sponsorCovered ?? false;
        isSponsoredClient = cachedGate.isSponsoredClient ?? false;
      } else {
        subscription = (gateResults[0] as {
          status: "trialing" | "active" | "past_due" | "cancelled" | "paused";
          trial_ends_at: string | null;
          current_period_ends_at: string | null;
          plan_tier: "base" | "plus";
        } | null) ?? null;
        coachSubscription = (gateResults[1] as {
          status: "trialing" | "active" | "past_due" | "cancelled" | "paused";
          trial_ends_at: string | null;
        } | null | undefined) ?? null;

        // Household members ride on the owner's subscription (needs
        // profile.household_id, known by now) and coach-sponsored seat
        // coverage (needs only user.id) are independent of each other — run
        // them concurrently instead of blocking one on the other. Cache-miss
        // + app-route only, so this extra hop is rare.
        if (isAppRoute) {
          const [ownerRow, seatRow] = await Promise.all([
            // Household members ride on the owner's subscription. The LEFT
            // JOIN returns a row whenever the caller belongs to a household
            // they do NOT own (owner_id != self) — that's our "is a member"
            // signal; the owner's sub columns are null when the owner has no
            // subscriptions row.
            profile?.household_id
              ? env.DB_CORE
                  .prepare(
                    "SELECT s.status AS owner_status, s.trial_ends_at AS owner_trial, s.plan_tier AS owner_tier " +
                    "FROM households h " +
                    "LEFT JOIN subscriptions s ON s.user_id = h.owner_id " +
                    "WHERE h.id = ? AND h.owner_id != ? LIMIT 1",
                  )
                  .bind(profile.household_id, user.id)
                  .first<{ owner_status: "trialing" | "active" | "past_due" | "cancelled" | "paused" | null; owner_trial: string | null; owner_tier: "base" | "plus" | null }>()
              : Promise.resolve(null),
            // Coach-sponsored seat coverage. The latest row decides (active →
            // covered; ended → the pure grace predicate). sponsor/revoke/lapse
            // writes bust this user's gate key, so a 5-min-stale entry can't
            // outlive a change.
            env.DB_CORE
              .prepare(
                "SELECT status, ended_at FROM sponsored_seats " +
                "WHERE client_user_id = ? ORDER BY started_at DESC LIMIT 1",
              )
              .bind(user.id)
              .first<{ status: string; ended_at: string | null }>()
              .catch(() => null),
          ]);
          if (ownerRow) {
            isHouseholdMember = true;
            // Member inherits the owner's tier (Plus flows to the partner).
            householdOwnerSub = ownerRow.owner_status
              ? { status: ownerRow.owner_status, trial_ends_at: ownerRow.owner_trial, plan_tier: ownerRow.owner_tier ?? "base" }
              : null;
          }
          if (seatRow) {
            isSponsoredClient = true;
            const { sponsorshipCovers } = await import("@/schemas/domain/subscription");
            sponsorCovered = sponsorshipCovers(seatRow);
          }
        }

        // Backfill the cache (fire-and-forget) so the next request hits KV —
        // but ONLY on an app route. The household/sponsor bundle fields are
        // computed only when isAppRoute (the lookups above are guarded on it),
        // so writing on a NON-app route would persist them as null/false. A
        // following /app/* request reads that poisoned entry as a cache HIT and
        // (because the bundle fields read false) wrongly denies a household
        // member / sponsored client for up to the 5-min TTL — the "repopulate
        // on next /app/* request" assumption never fires because there's no
        // longer a cache miss. Skipping the write on coach/other routes keeps
        // the gate cache always a full, app-route-accurate snapshot; the next
        // /app/* request does a (correct) cold read + write.
        if (isAppRoute) {
          void setCachedGateRows(env.KV_CACHE, user.id, {
            sub:               subscription,
            coachSub:          coachSubscription,
            householdOwnerSub: householdOwnerSub,
            isHouseholdMember: isHouseholdMember,
            sponsorCovered:    sponsorCovered,
            isSponsoredClient: isSponsoredClient,
          });
        }
      }
    } catch (err) {
      // Dev-only race: OpenNext bindings not ready yet. In production this
      // shouldn't happen; if it does we'd rather log and let the page render
      // than 500 the whole request. Mark the lookup as FAILED (not "profile
      // is null") so the onboarding/coach/admin gates below fail open rather
      // than bouncing an established user into onboarding / 404ing a coach.
      profileLookupFailed = true;
      // log.error routes to Sentry via forwardToSentry — a spike here
      // indicates a D1 binding issue or transient infrastructure problem.
      log.error("profile_sub_lookup_failed", { err, userId: user.id });
    }

    // ── Scheduled-deletion gate ─────────────────────────────────────────────
    // Account is in the 7-day grace window — pull them to the cancel page so
    // they can either cancel or sign out. Sessions were already revoked at
    // schedule time, but a fresh sign-in would land here.
    if (
      profile?.deletion_scheduled_at &&
      new Date(profile.deletion_scheduled_at).getTime() > Date.now() &&
      !isDeletionScheduledRoute
    ) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/auth/deletion-scheduled";
      redirectUrl.search   = "";
      return NextResponse.redirect(redirectUrl);
    }

    // ── Onboarding gate ─────────────────────────────────────────────────────
    // Block direct-URL access to portal pages until onboarding is complete.
    // Coaches bypass the customer wizard once they have an active coach
    // subscription (Compound is bundled). Coaches without a subscription land
    // at /coach/onboarding (plan selection) first.
    //
    // mic-onboarding-done is a 60 s cookie set by completeOnboarding() to
    // bridge the window where D1 replication lag might make the middleware
    // read a stale onboarding_completed_at = null from a read replica.
    // Subscription gate decision, computed ONCE here so the onboarding gate
    // can route a GATED consumer (expired local trial / missing row — the
    // bootstrap normally creates the 14-day card-free trial at first login,
    // 2026-07-07) to billing BEFORE the wizard, and the dedicated sub-gate
    // block below can reuse it.
    const subGate = gateForApp(subscription, {
      coachSubscription,
      householdOwnerSubscription: householdOwnerSub,
      isHouseholdMember,
      sponsorCovered,
      isSponsoredClient,
    });

    const onboardingDoneCookie = request.cookies.has("mic-onboarding-done");
    if (
      isAppRoute &&
      !profileLookupFailed &&
      !profile?.onboarding_completed_at &&
      !onboardingDoneCookie &&
      !isOnboardingRoute &&
      // Don't fire on billing/coverage-ended/reaccept/etc. — a not-onboarded
      // no-sub user is sent to /app/settings/billing, which is always-allowed;
      // without this guard the gate would redirect that page to itself (loop).
      !isPathAlwaysAllowed(pathname)
    ) {
      const isCoachOrAdmin = profile?.role === "coach" || profile?.role === "admin";
      const hasActiveCoachSub =
        coachSubscription?.status === "active" ||
        (coachSubscription?.status === "trialing" &&
          (!coachSubscription.trial_ends_at || new Date(coachSubscription.trial_ends_at) > new Date()));

      if (isCoachOrAdmin && hasActiveCoachSub) {
        // Active coach subscription — let them use the app without the
        // customer wizard. They can set up their personal budgeting later.
      } else if (isCoachOrAdmin) {
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.pathname = "/coach/onboarding";
        redirectUrl.search   = "";
        return NextResponse.redirect(redirectUrl);
      } else if (!subGate.allow) {
        // A gated consumer (expired trial / missing row) goes to billing
        // first, not the wizard — the wizard is pointless without app access.
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.pathname = subGate.redirectTo;
        redirectUrl.search   = "";
        return NextResponse.redirect(redirectUrl);
      } else {
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.pathname = "/app/onboarding";
        redirectUrl.search   = "";
        return NextResponse.redirect(redirectUrl);
      }
    }

    // ── Legal re-acceptance gate ────────────────────────────────────────────
    // A user who previously accepted a now-superseded version of the Terms,
    // Privacy Policy, or Coach Agreement must re-accept before continuing. Only
    // fires for fully-onboarded users (first-time acceptance is the onboarding /
    // coach-apply path's job) and never on the reaccept route itself (no loop).
    // getStaleLegalDocs treats NULL/undefined stored versions as "not stale", so
    // legacy rows and a stale post-deploy profile cache never false-trigger.
    if (
      isAppRoute &&
      profile?.onboarding_completed_at &&
      !isReacceptRoute &&
      profile &&
      getStaleLegalDocs(profile).length > 0
    ) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/app/legal/reaccept";
      redirectUrl.search   = "";
      return NextResponse.redirect(redirectUrl);
    }

    // ── Subscription gate ───────────────────────────────────────────────────
    // Reuses the `subGate` decision computed above. ALSO runs on the
    // onboarding route (2026-06-24, kept under the 2026-07-07 card-free local
    // trial): a gated user (expired trial / missing row) is sent to billing
    // even from /app/onboarding, which is no longer in the always-allowed
    // list. `/app/settings/billing` (the checkout destination) and the
    // coverage-ended/reaccept loop-avoidance paths stay reachable via
    // isPathAlwaysAllowed. Reaccept is still skipped so a stale-version user
    // can re-accept.
    //
    // Founder/admin billing bypass: the platform admin never gets locked out of
    // /app/* by their own subscription state, so cancelling their real Paddle
    // sub (to stop being charged) doesn't 404-loop them into /app/reactivate
    // once current_period_ends_at passes. Same two-signal isPlatformAdmin check
    // as the coach-gate bypass below (profiles.role='admin' AND the verified
    // email matching ADMIN_EMAIL, fail-closed on any error/unset env) — only
    // the single admin account ever pays the extra lookup.
    let isFounderAdmin = false;
    if (profile?.role === "admin") {
      try {
        const { getCloudflareContext } = await import("@opennextjs/cloudflare");
        const ctx = await getCloudflareContext({ async: true });
        isFounderAdmin = await isPlatformAdmin(user, ctx.env as unknown as CompoundEnv);
      } catch {
        isFounderAdmin = false;
      }
    }
    if (isAppRoute && !isReacceptRoute) {
      // Fail OPEN on a lookup failure, matching the onboarding (above) and
      // coach (below, 503) gates: `subscription` stays null when the D1 read
      // threw, and gateForApp(null) denies with no_subscription — without this
      // guard a transient D1 blip would flash a billing redirect at an active
      // paying subscriber. A genuine no-sub user's read returns a null ROW
      // (not a throw), so they are still correctly denied; the (app) layout's
      // own sub re-read backstops the rare open-through here.
      if (!isFounderAdmin && !profileLookupFailed && !subGate.allow && !isPathAlwaysAllowed(pathname)) {
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.pathname = subGate.redirectTo;
        redirectUrl.search   = "";
        return NextResponse.redirect(redirectUrl);
      }
    }

    // ── Coach gate ──────────────────────────────────────────────────────────
    // Customers (and anyone else without role coach|admin) get a 404 — not
    // 403 — so they can't confirm /coach/* exists.
    //
    // FAIL CLOSED on a lookup error: a D1 blip used to SKIP this gate, which let
    // any authenticated consumer reach the coach portal during the error window
    // (security review 2026-06-25). We now return 503 (transient) instead — a
    // legitimate coach retries and gets in once D1 recovers, while a non-coach
    // can never slip through. 503 (not 404) so we don't permanently tell a real
    // coach the route is gone; it leaks nothing about existence because ANY
    // portal route 503s on a profile-lookup failure, coach or not.
    if (isCoachRoute) {
      if (profileLookupFailed) {
        return new NextResponse("Service temporarily unavailable", {
          status: 503,
          headers: { "Retry-After": "5" },
        });
      }
      if (profile?.role !== "coach") {
        // Admin bypass (AUTH-1): bare role='admin' is NOT sufficient — the
        // bypass requires the same two-signal platform-admin invariant as
        // /admin (profiles.role='admin' AND the verified email matching
        // ADMIN_EMAIL, fail-closed when unset) via isPlatformAdmin. Fail
        // closed on any error — a real coach never enters this branch, so
        // only the (single) admin ever pays the extra check.
        let adminBypass = false;
        if (profile?.role === "admin") {
          try {
            const { getCloudflareContext } = await import("@opennextjs/cloudflare");
            const ctx = await getCloudflareContext({ async: true });
            adminBypass = await isPlatformAdmin(user, ctx.env as unknown as CompoundEnv);
          } catch {
            adminBypass = false;
          }
        }
        if (!adminBypass) {
          return new NextResponse("Not found", { status: 404 });
        }
      }
    }

    // ── Admin gate ──────────────────────────────────────────────────────────
    // Per spec: 404 (not 403) for unauthorized callers, AND the email must
    // match ADMIN_EMAIL. Role alone isn't sufficient — there's only
    // ever one admin. Unlike the coach gate, admin does NOT fail open on a
    // lookup error: it's the highest-privilege surface and the email invariant
    // must hold even during a D1 blip. A legitimate admin caught by a transient
    // failure 404s here, but the (admin) layout's own fail-closed role re-read
    // would bounce them to /app anyway — so failing closed here costs nothing
    // and preserves the no-enumeration + email-match guarantees.
    if (isAdminRoute) {
      const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
      // Fail CLOSED when ADMIN_EMAIL is unset (LIFE-4): the email half of the
      // two-signal admin invariant must hold — an unset/missing env var must
      // never widen the gate to role-only. Matches isPlatformAdmin
      // (lib/auth/require-admin.ts), which the /api/admin routes use.
      const isAdminEmail = adminEmail ? user.email?.toLowerCase() === adminEmail : false;
      if (profile?.role !== "admin" || !isAdminEmail) {
        return new NextResponse("Not found", { status: 404 });
      }
    }
  }

  // Write the refreshed activity cookie onto the FINAL response instance —
  // see the session-timeout block above for why this can't happen earlier.
  if (activityCookie) {
    response.cookies.set(ACTIVITY_COOKIE_NAME, activityCookie, {
      httpOnly: true,
      secure:   true,
      sameSite: "lax",
      path:     "/",
      maxAge:   COOKIE_MAX_AGE_S,
    });
  }

  return applyCsp(response, cspNonce);
}

export const config = {
  matcher: [
    /*
     * Match all paths except:
     *  - _next/static, _next/image, favicon, public assets
     *  - studio (Sanity)
     *  - api routes (they enforce their own auth)
     */
    "/((?!_next/static|_next/image|favicon.ico|studio|api|manifest.json|robots.txt|sitemap.xml|.*\\.(?:png|jpg|jpeg|svg|webp|ico|xlsx|pdf|json|xml|txt|woff|woff2)).*)",
  ],
};
