/**
 * Auth-coverage gate for the API surface (production audit L-1).
 *
 * `/api/*` is excluded from middleware by design — every route enforces its
 * own auth. The 2026-06-09 audit verified all routes do, but noted the
 * contract is "one missed import away from a hole". This test freezes it:
 * every `app/api/**​/route.ts` must reference a recognized auth mechanism,
 * or be explicitly listed in PUBLIC_ROUTES below with a reason.
 *
 * Adding a new route?
 *   • Authenticated → call getApiUser()/requireAdmin()/etc. and this test
 *     passes automatically.
 *   • Deliberately public → add it to PUBLIC_ROUTES with a one-line reason
 *     (and make sure it's rate-limited / unguessable / read-only).
 * Never satisfy this test by adding a fake marker reference.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const API_DIR = join(process.cwd(), "app", "api");

/**
 * A route is considered authenticated when its source references at least
 * one of these mechanisms. Markers are source-level (imports/identifiers),
 * so deleting the auth call while keeping the import would still pass —
 * the gate catches the realistic failure mode (a new route written with no
 * auth at all), not a malicious one.
 */
const AUTH_MARKERS: RegExp[] = [
  /\bgetApiUser\b/,            // session/bearer user auth (lib/auth/api-user)
  /\bverifyAccessTokenString\b/, // direct JWKS bearer verification (lib/auth/jwt-fast) — used by routes that need raw token claims (e.g. /api/auth/step-up reads `amr`); this is the same verifier getApiUser wraps
  /\brequireAdmin\b/,          // admin gate (role + ADMIN_EMAIL)
  /@\/lib\/auth\/server/,      // Supabase server client (createClient → getUser)
  /\bverifyCfAccessJwt\b/,     // Cloudflare Access JWT (admin signin)
  /\bverifyUnsubToken\b/,      // HMAC unsubscribe token
  /\bJOBS_TRIGGER_SECRET\b/,   // internal worker-to-worker shared secret
  /\bHEALTH_CHECK_SECRET\b/,   // uptime-monitor shared secret
  /\bverifyStripeSignature\b/, // Stripe webhook signature
  /\bparseWebhook\b/,          // billing-provider webhook verify+parse (provider.parseWebhook verifies the signature, then maps to a canonical event — see lib/billing)
  /\bsyncAppleSubscription\b/, // Apple ASSN webhook — hint-model auth: the body is NEVER trusted; syncAppleSubscription fetches authoritative state from the App Store Server API (our ES256-authenticated TLS call), so a forged POST can only trigger a re-fetch of real state (lib/billing/apple/server-api.ts trust model)
  /\bsyncGoogleSubscription\b/, // Google Play RTDN webhook — same hint model as Apple (Play Developer API is the trust boundary), plus Pub/Sub OIDC token verification in the route itself
  /\bverifyPlaidSignature\b/,  // Plaid webhook JWT verification
  /\bRESEND_WEBHOOK_SECRET\b/, // Resend (svix) webhook signature
  /x-sanity-webhook-secret/,   // Sanity webhook shared-secret header
];

/**
 * Documented-public routes (audited 2026-06-09, finding L-1). Each is
 * non-state-mutating or abuse-limited. Paths are app/api-relative,
 * forward-slash, without the trailing /route.ts.
 */
const PUBLIC_ROUTES = new Map<string, string>([
  ["csp-report",          "browser-sent CSP violation beacon; KV rate-limited"],
  ["vitals",              "browser-sent web-vitals beacon; KV rate-limited"],
  ["mobile/version",      "public minimum-app-version probe; static KV read"],
  ["public/funds/search", "public fund-ticker search; rate-limited, no user data"],
  ["r2/[...key]",         "unguessable object keys are the access control"],
  ["share/[shareId]/data","unguessable shareId is the access control; rate-limited"],
  ["subscribe",           "public newsletter signup; Turnstile + rate-limited"],
  ["push/vapid",          "serves the public VAPID key — public by definition"],
  ["search",              "public marketing content search (tier resolved best-effort via resolveContentTier); KV rate-limited, no user data in the index"],
  ["search/answer",       "public ask-the-blog RAG over marketing content; KV rate-limited + AI budget breaker + 24h cache"],
  ["blog/posts",          "public blog-list pagination; public content, param-clamped, edge-cached"],
]);

function findRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...findRouteFiles(full));
    } else if (entry === "route.ts") {
      out.push(full);
    }
  }
  return out;
}

describe("API route auth coverage", () => {
  const routeFiles = findRouteFiles(API_DIR);

  it("finds a plausible number of API routes (glob sanity check)", () => {
    // 115 at audit time — if this ever reads 0/low, the walker broke and the
    // suite below would vacuously pass.
    expect(routeFiles.length).toBeGreaterThan(100);
  });

  it("every route references an auth mechanism or is documented public", () => {
    const unprotected: string[] = [];

    for (const file of routeFiles) {
      const key = relative(API_DIR, file)
        .split(sep)
        .join("/")
        .replace(/\/route\.ts$/, "");
      const source = readFileSync(file, "utf8");
      const hasAuth = AUTH_MARKERS.some((re) => re.test(source));
      if (!hasAuth && !PUBLIC_ROUTES.has(key)) {
        unprotected.push(key);
      }
    }

    // A non-empty array here means a route has neither an auth-mechanism
    // reference nor a PUBLIC_ROUTES entry — see the header comment for how
    // to resolve it.
    expect(unprotected).toEqual([]);
  });

  it("PUBLIC_ROUTES contains no stale entries", () => {
    const existing = new Set(
      routeFiles.map((f) =>
        relative(API_DIR, f).split(sep).join("/").replace(/\/route\.ts$/, ""),
      ),
    );
    const stale = [...PUBLIC_ROUTES.keys()].filter((k) => !existing.has(k));
    expect(stale).toEqual([]);
  });
});
