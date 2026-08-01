/**
 * Zod schema for every environment variable the app reads.
 *
 * Two views of the same set of variables:
 *   • `envSchema`        — strict (everything required for production)
 *   • `envSchemaRuntime` — lenient (allows dev/test runs without Plaid etc.)
 *
 * Call `parseEnv(process.env)` at startup to assert all required vars exist
 * and have the right shape. `safeParseEnv()` returns structured errors instead
 * of throwing — used by /api/health.
 */

import { z } from "zod";

// ── Reusable bits ─────────────────────────────────────────────────────────────

const httpsOrLocalhost = z
  .string()
  .url()
  .refine((u) => u.startsWith("https://") || u.startsWith("http://localhost"), {
    message: "Must use HTTPS (or http://localhost for development).",
  });

const positiveIntString = z
  .string()
  .regex(/^\d+$/, "Must be a positive integer.")
  .refine((s) => parseInt(s, 10) > 0, "Must be greater than zero.");

const plaidEnv = z.enum(["sandbox", "development", "production"]);

// ── Core required vars ────────────────────────────────────────────────────────

const requiredSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL:      httpsOrLocalhost,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20, "Supabase anon key looks too short."),
  SUPABASE_SERVICE_ROLE_KEY:     z.string().min(20, "Supabase service-role key looks too short."),
  DATA_ENCRYPTION_KEY:           z
    .string()
    .regex(/^[0-9a-fA-F]+$/, "Must be a hex string (generate with `openssl rand -hex 32`).")
    .length(64, "Must be exactly 32 bytes = 64 hex chars."),
  RESEND_API_KEY:                z.string().min(10, "Resend API key looks too short."),
});

// ── Optional / feature-flagged vars ───────────────────────────────────────────

const optionalSchema = z.object({
  // Plaid — required only when Plaid features are exercised at runtime
  PLAID_CLIENT_ID:      z.string().min(10).optional(),
  PLAID_SECRET:         z.string().min(10).optional(),
  PLAID_ENV:            plaidEnv.optional(),
  PLAID_WEBHOOK_SECRET: z.string().optional(),
  // Estimated Plaid cost per active CONNECTED ACCOUNT per month, in USD
  // (2026 Plaid pricing model). Drives the admin cost dashboard. Default
  // $0.30 in code. `PLAID_COST_PER_ACCOUNT` is preferred; the legacy
  // `PLAID_COST_PER_ITEM` is still read as a fallback (see lib/admin/metrics.ts).
  PLAID_COST_PER_ACCOUNT: z.coerce.number().nonnegative("Must be a non-negative number.").optional(),
  PLAID_COST_PER_ITEM:    z.coerce.number().nonnegative("Must be a non-negative number.").optional(),
  // USD per /api/plaid/refresh-balance call. Default $0.12 in code.
  PLAID_COST_REFRESH_PER_CALL: z.coerce.number().nonnegative("Must be a non-negative number.").optional(),

  // Resilience tuning — all default in code if absent
  PLAID_RETRY_MAX:                 positiveIntString.optional(),
  PLAID_RETRY_BASE_DELAY_MS:       positiveIntString.optional(),
  PLAID_RETRY_MAX_DELAY_MS:        positiveIntString.optional(),
  PLAID_REQUEST_TIMEOUT_MS:        positiveIntString.optional(),
  PLAID_CIRCUIT_BREAKER_THRESHOLD: positiveIntString.optional(),
  PLAID_CIRCUIT_BREAKER_RESET_MS:  positiveIntString.optional(),
  SUPABASE_RETRY_MAX:              positiveIntString.optional(),
  SUPABASE_RETRY_BASE_DELAY_MS:    positiveIntString.optional(),
  SUPABASE_REQUEST_TIMEOUT_MS:     positiveIntString.optional(),

  // Email
  RESEND_FROM_EMAIL: z.string().email().optional(),
  // Resend webhook signing secret (format: whsec_<base64>). When set, the
  // /api/webhooks/resend route verifies inbound delivery/open/bounce events.
  // Unset → the route returns 404 (anti-enumeration).
  RESEND_WEBHOOK_SECRET: z.string().startsWith("whsec_").optional(),

  // Sanity (CMS)
  NEXT_PUBLIC_SANITY_PROJECT_ID: z.string().optional(),
  NEXT_PUBLIC_SANITY_DATASET:    z.string().optional(),
  SANITY_API_TOKEN:              z.string().optional(),
  // Verifies the Sanity content webhook (app/api/webhooks/sanity). Declared so
  // a missing/typo'd value is visible, not a silent permanent 404 on the route.
  SANITY_WEBHOOK_SECRET:         z.string().min(16, "Sanity webhook secret must be at least 16 chars.").optional(),

  // Dedicated HMAC key for one-click unsubscribe tokens (lib/unsub-token).
  // Optional — falls back to DATA_ENCRYPTION_KEY when unset. Set it to separate
  // the token-signing key from the field-encryption key (one key per purpose).
  UNSUB_TOKEN_SECRET:            z.string().min(16, "Unsub token secret must be at least 16 chars.").optional(),

  // App
  NEXT_PUBLIC_SITE_URL: httpsOrLocalhost.optional(),
  NEXT_PUBLIC_APP_URL:  httpsOrLocalhost.optional(),
  ADMIN_ALERT_EMAIL:    z.string().email().optional(),

  // Marketing
  NEXT_PUBLIC_CALENDLY_URL:         httpsOrLocalhost.optional(),
  NEXT_PUBLIC_YOUTUBE_CHANNEL_ID:   z.string().optional(),
  // HubSpot Conversations chat widget portal id (numeric, na2 hublet).
  // Read by components/marketing/HubSpotChat; unset = widget off.
  NEXT_PUBLIC_HUBSPOT_PORTAL_ID:    z.string().regex(/^\d+$/).optional(),

  // Resend marketing topics (newsletter + product updates). Topic ids
  // ("topic_…") from the Resend dashboard; the marketing-audience sync
  // (lib/marketing/audience.ts) opts contacts in/out of these. When a topic id
  // is unset the relevant channel toggle still persists locally but has no
  // Resend side-effect (best-effort sync). Audience (consumer/coach) +
  // signup_source are Resend contact properties, not env-configured.
  // Full-access Resend key for marketing-audience ops (contacts/topics). The
  // transactional RESEND_API_KEY is send-only (restricted) and 401s on these
  // endpoints, so the marketing sync uses this dedicated key. Optional —
  // unset = best-effort no-op.
  RESEND_MARKETING_API_KEY:          z.string().optional(),
  RESEND_TOPIC_NEWSLETTER_ID:        z.string().optional(),
  RESEND_TOPIC_PRODUCT_UPDATES_ID:   z.string().optional(),
  // Optional from-address for marketing/lifecycle mail once the dedicated
  // marketing subdomain (news.makeitcompound.com) is verified in Resend.
  // Unset = falls back to the root-domain sender. Isolates marketing sending
  // reputation from transactional (sign-in/billing/security) mail.
  RESEND_MARKETING_FROM:             z.string().optional(),

  // Background jobs (cron trigger shared secret)
  JOBS_TRIGGER_SECRET: z.string().min(32, "JOBS_TRIGGER_SECRET must be at least 32 chars.").optional(),

  // Cost-monitor daily edge function trigger secret. Same anti-enumeration
  // posture as RETENTION_TRIGGER_SECRET.
  COST_MONITOR_TRIGGER_SECRET: z.string().min(32, "COST_MONITOR_TRIGGER_SECRET must be at least 32 chars.").optional(),

  // Platform admin — only this email gets the 'admin' role at the app layer.
  // The DB role column is set at signup; this env var is the source of truth
  // for promoting/demoting and gating /admin/* routes. Optional so dev runs
  // don't need it configured.
  ADMIN_EMAIL: z.string().email().optional(),

  // Billing provider selector. Unset = "paddle" (the sole provider; Stripe was
  // removed 2026-06-16). getBillingProvider() throws on "stripe". Declared here
  // (not just read from process.env) so the superRefine prod guard below can see
  // it — Zod strips undeclared keys before refinements run.
  BILLING_PROVIDER:                   z.string().optional(),

  // Pre-launch signup gate (lib/signups.ts). Declared here so the superRefine
  // below can read it: Paddle config is only hard-required once signups are
  // OPEN (you can't take payments before you can take signups). See CLAUDE.md.
  SIGNUPS_ENABLED:                    z.string().optional(),

  // /api MFA gate rollout phase (lib/auth/api-user.ts). Unset/anything else =
  // "off" (inert). "log" = Phase 0, compute + log a would-block but never deny;
  // "enforce" = Phase 1, deny an enrolled aal1 caller on data routes. Read
  // directly in lib/auth/api-user.ts; declared here for documentation + typo
  // visibility. See specs/auth-and-sessions.md.
  MFA_API_ENFORCEMENT:                z.enum(["off", "log", "enforce"]).optional(),

  // Master Workers-AI kill switch (lib/ai/budget.ts aiDisabled). Default ON —
  // only an explicit falsey value ("false"/"0"/"no"/"off") disables; when off
  // every AI surface serves its deterministic fallback (zero model calls).
  // Set "false" on the dev workers (both wrangler configs). Read directly
  // (env binding first, then process.env); declared here for documentation +
  // typo visibility. See specs/ai-features.md.
  AI_ENABLED:                         z.string().optional(),

  // Search-analytics admin dashboard (lib/admin/search-analytics.ts). A
  // Cloudflare API token scoped to Account Analytics: Read ONLY — never the
  // same token as CLOUDFLARE_API_TOKEN (Browser Rendering: Edit). Read
  // directly via process.env; declared here for documentation + typo
  // visibility. Unset = /admin/search-analytics renders a "not configured"
  // state rather than erroring.
  ANALYTICS_SQL_TOKEN:                z.string().optional(),

  // Paddle billing — the sole payment provider (Stripe removed 2026-06-16).
  // Optional at the field level, but the superRefine below HARD-REQUIRES the
  // core four (API key, webhook secret, consumer monthly + annual price IDs) in
  // production when the provider resolves to Paddle — a prod worker missing them
  // boots fine and only fails at the first checkout/webhook otherwise. A deploy
  // to a non-prod env (e.g. the dev worker) is unaffected.
  //   PADDLE_API_KEY           Bearer token for the Paddle Billing REST API
  //   PADDLE_ENV               "sandbox" (default) | "production"
  //   PADDLE_WEBHOOK_SECRET    verifies the Paddle-Signature HMAC on the webhook
  //   PADDLE_CLIENT_TOKEN      public client-side token for the /checkout page
  //   PADDLE_MONTHLY_PRICE_ID  pri_...
  //   PADDLE_ANNUAL_PRICE_ID   pri_...
  // NOTE: price IDs are plain optional strings, NOT `.startsWith("pri_")`.
  // They are opaque provider ids; a malformed value must surface at the billing
  // call, never crash boot. Critically, prod carries PLACEHOLDER_pri_* values
  // pre-launch — a field-level startsWith made assertEnv() throw at startup and
  // took prod down (2026-06-16). Presence of REAL values is enforced by the
  // launch-time refine below (prod + signups open + Paddle).
  PADDLE_API_KEY:                     z.string().optional(),
  PADDLE_ENV:                         z.enum(["sandbox", "production"]).optional(),
  PADDLE_WEBHOOK_SECRET:              z.string().optional(),
  PADDLE_CLIENT_TOKEN:                z.string().optional(),
  PADDLE_MONTHLY_PRICE_ID:            z.string().optional(),
  PADDLE_ANNUAL_PRICE_ID:             z.string().optional(),
  // Compound Plus (upper tier) price ids. Optional + NOT in the launch refine:
  // Plus is an additive tier that can ship after launch, so prod must boot
  // without them (a missing Plus price just means no Plus checkout exists yet,
  // and classifyPaddlePrice can't map a Plus webhook → tier='plus').
  PADDLE_PLUS_MONTHLY_PRICE_ID:       z.string().optional(),
  PADDLE_PLUS_ANNUAL_PRICE_ID:        z.string().optional(),

  // Compound for Coaches — coach platform plans. Optional so dev/CI runs
  // without them don't fail.
  PADDLE_COACH_STARTER_PRICE_ID:      z.string().optional(),
  PADDLE_COACH_GROWTH_PRICE_ID:       z.string().optional(),
  PADDLE_COACH_PRO_PRICE_ID:          z.string().optional(),
  // Sponsored-seat add-on price (quantity-billed at COACH_SEAT_OVERAGE_USD
  // per seat beyond the plan's included allotment). Unset = overage seat
  // billing unavailable; sponsoring past the included seats is blocked.
  PADDLE_COACH_SEAT_PRICE_ID:         z.string().optional(),

  // Apple IAP (StoreKit 2) — second billing provider, consumer tiers only
  // (docs/apple-iap-plan.md). All optional: unset = feature dark
  // (/api/webhooks/apple 503s, /api/billing/apple/verify returns
  // `apple_not_configured`). Main worker only — the consumer worker never
  // talks to Apple. Issuer/key id + the .p8 private key come from an App
  // Store Connect in-app-purchase API key; set all three via
  // `wrangler secret put` together.
  //   APPLE_IAP_ISSUER_ID    App Store Connect issuer id (UUID)
  //   APPLE_IAP_KEY_ID       Key id of the .p8 in-app-purchase key
  //   APPLE_IAP_PRIVATE_KEY  PKCS#8 PEM (raw or \n-escaped)
  //   APPLE_IAP_BUNDLE_ID    defaults to com.makeitcompound.app in code
  //   APPLE_IAP_ENV          primary Server API env; the client ALWAYS falls
  //                          back to the other env on transaction-not-found
  //                          (App Review purchases are sandbox against prod)
  APPLE_IAP_ISSUER_ID:                z.string().optional(),
  APPLE_IAP_KEY_ID:                   z.string().optional(),
  APPLE_IAP_PRIVATE_KEY:              z.string().optional(),
  APPLE_IAP_BUNDLE_ID:                z.string().optional(),
  APPLE_IAP_ENV:                      z.enum(["sandbox", "production"]).optional(),

  // Google Play Billing — third billing provider, consumer tiers only
  // (docs/apple-iap-plan.md Part 2). All optional: unset = feature dark
  // (/api/webhooks/google-play 503s, /api/billing/google/verify returns
  // `google_not_configured`). Main worker only.
  //   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON  service-account key (raw or base64
  //                                     JSON; needs androidpublisher access
  //                                     granted in Play Console → API access)
  //                                     — `wrangler secret put`
  //   GOOGLE_PLAY_PACKAGE_NAME          defaults to com.makeitcompound.app
  //   GOOGLE_PLAY_RTDN_AUDIENCE         expected OIDC `aud` on Pub/Sub push
  //                                     deliveries (wrangler var; unset
  //                                     disables the check)
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON:   z.string().optional(),
  GOOGLE_PLAY_PACKAGE_NAME:           z.string().optional(),
  GOOGLE_PLAY_RTDN_AUDIENCE:          z.string().optional(),

  // Health-check shared secret. Sent as `x-health-token` by the uptime
  // monitor and CI smoke test; requests without a matching value get 404
  // (not 401/403) so probes can't even confirm the endpoint exists.
  HEALTH_CHECK_SECRET: z.string().min(32, "HEALTH_CHECK_SECRET must be at least 32 chars.").optional(),

  // Session-lifetime + step-up MFA HMAC secrets. Read directly by
  // lib/session-timeout.ts (idle + 12h absolute session cap) and
  // lib/mfa/step-up.ts (the "verified MFA recently" gate on destructive
  // actions — account delete, MFA/recovery changes, session revoke, data
  // export). BOTH gates FAIL OPEN when their secret is absent: the session cap
  // is skipped and the step-up gate becomes a no-op. STEP_UP_SECRET falls back
  // to SESSION_TIMEOUT_SECRET, so requiring SESSION_TIMEOUT_SECRET in
  // production (superRefine below) closes BOTH holes. Declared here (optional
  // at field level so dev/CI/jest still parse) only so the prod guard can see
  // them — Zod strips undeclared keys before refinements run. Same
  // fail-at-deploy posture as TURNSTILE_SECRET_KEY. (Security review 2026-06-25.)
  SESSION_TIMEOUT_SECRET: z.string().min(32, "SESSION_TIMEOUT_SECRET must be at least 32 chars.").optional(),
  STEP_UP_SECRET:         z.string().min(32, "STEP_UP_SECRET must be at least 32 chars.").optional(),

  // Cloudflare Turnstile. The server secret gates magic-link sign-in/signup,
  // /coaches/apply, and /api/coach/connect via verifyTurnstileToken, which
  // FAILS CLOSED in production when the secret is absent (login breaks with
  // "Verification is temporarily unavailable"). Declared optional here so
  // dev/CI without a configured site key still parse, but the superRefine
  // below makes it required in production. NEXT_PUBLIC_TURNSTILE_SITE_KEY is
  // the matching client widget key; when unset the client emits the sentinel
  // captchaToken="dev", which the helper rejects.
  //
  // Dev (local + deployed dev worker) intentionally leaves this unset or sets
  // it to "" to disable the captcha, and the OpenNext runtime can surface an
  // empty/unset value as null. A bare `.min(1).optional()` REJECTS both "" and
  // null (optional only permits *absent*) — that fails env validation in the
  // instrumentation hook and breaks dev boot. Normalize null/"" → undefined so
  // an empty value is cleanly "disabled"; a real key still must be non-empty.
  // Production is still enforced by the superRefine below (fail-closed).
  TURNSTILE_SECRET_KEY:            z.preprocess(
    (v) => {
      if (typeof v !== "string") return undefined;
      const t = v.trim();
      return t === "" ? undefined : t;
    },
    z.string().min(1, "TURNSTILE_SECRET_KEY must not be empty.").optional(),
  ),
  // Public widget key. Dev intentionally sets this to "" (empty) as a wrangler
  // var to disable the captcha (see wrangler.jsonc env.dev), and the OpenNext
  // runtime can surface an unset/empty NEXT_PUBLIC_* as `null` rather than
  // `undefined` — both of which a bare `.optional()` REJECTS ("Invalid input:
  // expected string, received null"), crashing the whole worker on boot
  // (the 2026-06-03 dev 500). Normalize null/"" → undefined so an absent key
  // is cleanly "disabled" while a real key still must be a non-empty string.
  NEXT_PUBLIC_TURNSTILE_SITE_KEY:  z.preprocess(
    (v) => {
      if (typeof v !== "string") return undefined;
      const t = v.trim();
      return t === "" ? undefined : t;
    },
    z.string().min(1).optional(),
  ),

  // Home-value integration (net-worth property valuation). All optional /
  // feature-gated — read directly in code, none required at boot.
  //   HOME_VALUE_ENABLED  master gate ("true"/"1"/"yes" = on). Off by default
  //                       so the integration ships dark; flip per-env like the
  //                       PLAID_*_ENABLED switches.
  //   HOME_VALUE_PROVIDER which AVM source (default "rentcast"; unknown value
  //                       throws in getHomeValueProvider() rather than silently
  //                       mis-valuing). Abstraction point for ATTOM/Zillow later.
  //   RENTCAST_API_KEY    X-Api-Key for RentCast; unset → estimate calls throw
  //                       HomeValueError(auth). Self-serve key, free tier
  //                       (50 calls/mo), paid plans above.
  //   RENTCAST_API_BASE_URL  override the RentCast base (tests/mocks).
  //   HOME_VALUE_COST_PER_LOOKUP  est. USD per AVM call, for the cost-alert
  //                       tripwire (added with the refresh cron). Default in code.
  HOME_VALUE_ENABLED:           z.string().optional(),
  HOME_VALUE_PROVIDER:          z.string().optional(),
  RENTCAST_API_KEY:             z.string().optional(),
  RENTCAST_API_BASE_URL:        httpsOrLocalhost.optional(),
  HOME_VALUE_COST_PER_LOOKUP:   z.coerce.number().nonnegative("Must be a non-negative number.").optional(),
  // Resilience tuning — default in code if absent.
  HOME_VALUE_REQUEST_TIMEOUT_MS: positiveIntString.optional(),
  HOME_VALUE_RETRY_MAX:          positiveIntString.optional(),
  HOME_VALUE_RETRY_BASE_DELAY_MS: positiveIntString.optional(),
  HOME_VALUE_RETRY_MAX_DELAY_MS: positiveIntString.optional(),

  // Fast JWT verification secret. lib/auth/jwt-fast.ts reads this to verify the
  // Supabase access token LOCALLY (no network round-trip) on every
  // middleware-authenticated request. When absent the fast path silently falls
  // back to a full Supabase call (~30-80ms/request). Declared here (optional —
  // the fallback is functional) so a missing/misspelled key surfaces in
  // /api/health warnings instead of silently degrading every page load.
  SUPABASE_JWT_SECRET: z.string().min(20, "SUPABASE_JWT_SECRET looks too short.").optional(),

  // Monitoring. NEXT_PUBLIC_SENTRY_DSN is the var the runtime ACTUALLY reads
  // (lib/sentry-config.ts, src/workers/queue-consumer.ts) — declared here so a
  // missing/typo'd DSN surfaces in /api/health warnings. The legacy SENTRY_DSN
  // name is NOT read by any code (kept declared only so an operator who sets the
  // old name still validates — it just won't enable Sentry; see the warning).
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
  SENTRY_DSN:        z.string().optional(),
  SENTRY_AUTH_TOKEN: z.string().optional(),

  // Standard Next.js
  NODE_ENV: z.enum(["development", "test", "production"]).optional(),

  // Cloudflare environment marker (wrangler `vars`). "production" on the prod
  // worker, "development" on the deployed dev worker. This — NOT NODE_ENV — is
  // the real "is this production?" signal: OpenNext builds BOTH workers with
  // NODE_ENV="production", so NODE_ENV can't tell prod from the dev worker.
  ENVIRONMENT: z.enum(["development", "production"]).optional(),
});

/**
 * Full env schema — required vars merged with optional ones.
 * Unknown extra vars are allowed (env contains many platform-injected values).
 */
export const envSchema = requiredSchema.merge(optionalSchema).superRefine((env, ctx) => {
  // Turnstile fails closed in production: verifyTurnstileToken returns
  // "Verification is temporarily unavailable" for EVERY sign-in/signup when
  // the secret is missing. A trailing-space-named wrangler secret
  // ("TURNSTILE_SECRET_KEY ") reads as undefined and trips this too — exactly
  // the misconfiguration that broke prod login on 2026-06-03. Make it a hard
  // failure in production so a bad/absent value surfaces at deploy + /api/health
  // instead of silently locking everyone out.
  //
  // Key off ENVIRONMENT, not NODE_ENV: the deployed DEV worker is an OpenNext
  // production build (NODE_ENV="production") but intentionally omits Turnstile.
  // Using NODE_ENV here is what 500'd the entire dev worker on 2026-06-03.
  const isProd = env.ENVIRONMENT
    ? env.ENVIRONMENT === "production"
    : env.NODE_ENV === "production";
  if (isProd && !env.TURNSTILE_SECRET_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["TURNSTILE_SECRET_KEY"],
      message:
        "TURNSTILE_SECRET_KEY is required in production (sign-in/signup fail closed without it). " +
        "Verify the wrangler secret name has no trailing whitespace.",
    });
  }

  // Session cap + step-up MFA fail OPEN without their HMAC secret: the idle/
  // absolute session timeout (lib/session-timeout.ts) is skipped and the
  // step-up gate on destructive actions (lib/mfa/step-up.ts) becomes a no-op.
  // step-up falls back to SESSION_TIMEOUT_SECRET, so requiring it in production
  // makes BOTH gates fail closed. Surface a missing secret at deploy + /api/health
  // instead of silently shipping with the timeout + step-up MFA gate disabled —
  // same fail-fast posture as TURNSTILE_SECRET_KEY. Unlike Turnstile/Paddle this
  // is NOT gated on signups being open: it protects existing logged-in sessions,
  // which exist (admin/coach) even while public signups are closed pre-launch.
  // (Security review 2026-06-25.)
  if (isProd && !env.SESSION_TIMEOUT_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["SESSION_TIMEOUT_SECRET"],
      message:
        "SESSION_TIMEOUT_SECRET is required in production — without it the idle + absolute " +
        "session cap is skipped AND the step-up MFA gate on destructive actions (which falls " +
        "back to this secret) becomes a no-op. Set it as a Worker secret on the main worker.",
    });
  }

  // /admin (and the coach admin-bypass) fails CLOSED without ADMIN_EMAIL since
  // the 2026-07-01 audit fix (LIFE-4): the middleware + admin layout + API
  // gates all require role='admin' AND the email match, so an unset/typo'd
  // value silently locks the platform admin out rather than (as before)
  // widening the gate to any role='admin' row. Surface that at deploy instead
  // of at the first locked-out /admin visit. NOT gated on signups — the admin
  // account exists pre-launch.
  if (isProd && !env.ADMIN_EMAIL) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["ADMIN_EMAIL"],
      message:
        "ADMIN_EMAIL is required in production — the /admin gates (middleware, layout, API) " +
        "require the admin's email to MATCH it and fail closed when unset, so a missing value " +
        "locks the platform admin out. Set it as a Worker secret on the main worker.",
    });
  }

  // Health check fails CLOSED without its secret: tokenMatches() returns false
  // for EVERY request when HEALTH_CHECK_SECRET is absent, so /api/health 404s to
  // ALL callers — including the uptime monitor + the CI post-deploy smoke test.
  // The gap is invisible until the first on-call incident. Require it in prod
  // (isProd-gated, NOT signups — it protects monitoring of the admin/coach paths
  // even pre-launch) so a missing secret fails at deploy + /api/health instead.
  if (isProd && !env.HEALTH_CHECK_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["HEALTH_CHECK_SECRET"],
      message:
        "HEALTH_CHECK_SECRET is required in production — without it /api/health returns 404 to " +
        "every caller (uptime monitor + CI smoke test break silently). Set the same value as a " +
        "Worker secret, a GitHub Actions secret, and in the uptime monitor.",
    });
  }

  // Billing fails closed in production: Paddle is the SOLE provider
  // (getBillingProvider() defaults to "paddle" and throws on "stripe"), and
  // every PADDLE_* var is otherwise .optional(). Without this guard, a prod
  // worker missing the API key / webhook secret / consumer price IDs BOOTS
  // FINE and only fails at the first checkout or webhook — silently leaving a
  // paying user gated. Mirror the Turnstile fail-at-deploy behavior: surface
  // the misconfiguration at startup + /api/health instead.
  //
  // Gated on signups being OPEN (mirrors lib/signups.ts): during the pre-launch
  // window prod runs with signups CLOSED and no billing provider configured
  // (Paddle MoR still pending), so requiring Paddle vars then would block the
  // pre-launch deploy itself. Requiring them only once signups open enforces the
  // correct launch order — you cannot open prod signups without billing wired.
  const billingProvider = (env.BILLING_PROVIDER ?? "paddle").toLowerCase();
  const signupsOpen = (() => {
    const ex = env.SIGNUPS_ENABLED?.trim().toLowerCase();
    if (ex != null && ex !== "") return ex === "true" || ex === "1" || ex === "yes";
    return !isProd; // unset → open everywhere except production
  })();
  if (isProd && signupsOpen && billingProvider === "paddle") {
    const requiredPaddle: Array<[keyof typeof env, string]> = [
      ["PADDLE_API_KEY", "Paddle Billing REST API bearer token"],
      ["PADDLE_WEBHOOK_SECRET", "verifies the Paddle-Signature HMAC on /api/webhooks/paddle"],
      ["PADDLE_MONTHLY_PRICE_ID", "consumer monthly price (checkout fails without it)"],
      ["PADDLE_ANNUAL_PRICE_ID", "consumer annual price (checkout fails without it)"],
    ];
    for (const [key, why] of requiredPaddle) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key as string],
          message: `${key} is required to open signups in production on Paddle — ${why}. (Configure Paddle before setting SIGNUPS_ENABLED=true.)`,
        });
      }
    }
  }
});

export type Env = z.infer<typeof envSchema>;

// ── Parse helpers ─────────────────────────────────────────────────────────────

export interface EnvParseError {
  variable: string;
  message: string;
}

export interface EnvParseResult {
  ok: boolean;
  data: Env | null;
  errors: EnvParseError[];
  /** Names of optional features that are missing one or more vars. */
  warnings: string[];
}

/**
 * Validate process.env (or any environment-like record).
 * Returns structured errors and warnings — never throws.
 */
export function safeParseEnv(env: Record<string, string | undefined>): EnvParseResult {
  const result = envSchema.safeParse(env);
  const warnings: string[] = [];

  // Detect feature-level partial configuration
  if (env.PLAID_CLIENT_ID && !env.PLAID_SECRET) warnings.push("PLAID_CLIENT_ID set but PLAID_SECRET missing.");
  if (env.PLAID_SECRET    && !env.PLAID_CLIENT_ID) warnings.push("PLAID_SECRET set but PLAID_CLIENT_ID missing.");
  if (!env.PLAID_CLIENT_ID && !env.PLAID_SECRET)   warnings.push("Plaid not configured — banking features disabled.");
  if (!env.RESEND_FROM_EMAIL) warnings.push("RESEND_FROM_EMAIL not set — emails will use the default sender.");
  if (env.NODE_ENV === "production" && env.PLAID_ENV !== "production") {
    warnings.push(`PLAID_ENV="${env.PLAID_ENV ?? "(unset)"}" but NODE_ENV is production — verify this is intentional.`);
  }
  // Observability + perf visibility (declared optional; the runtime degrades
  // gracefully, but a silent miss is exactly what these warnings exist to surface).
  if (!env.NEXT_PUBLIC_SENTRY_DSN) {
    warnings.push("NEXT_PUBLIC_SENTRY_DSN not set — Sentry error monitoring is DISABLED (runtime reads this name, not SENTRY_DSN).");
  }
  if (!env.SUPABASE_JWT_SECRET) {
    warnings.push("SUPABASE_JWT_SECRET not set — the fast local JWT path is off; every authenticated request pays a full Supabase round-trip.");
  }

  if (result.success) {
    return { ok: true, data: result.data, errors: [], warnings };
  }

  const errors: EnvParseError[] = result.error.issues.map((issue) => ({
    variable: issue.path.join(".") || "(root)",
    message:  issue.message,
  }));

  return { ok: false, data: null, errors, warnings };
}

/** Parse env — throws a helpful error if anything required is missing or malformed. */
export function parseEnv(env: Record<string, string | undefined>): Env {
  const result = safeParseEnv(env);
  if (result.ok && result.data) return result.data;

  const summary = result.errors
    .map((e) => `  • ${e.variable}: ${e.message}`)
    .join("\n");

  throw new Error(
    `Environment validation failed:\n${summary}\n\n` +
    "Check your .env.local or Cloudflare Pages environment settings."
  );
}
