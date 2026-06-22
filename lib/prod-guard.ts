/**
 * Production "fail-closed" guard.
 *
 * Several security primitives (field encryption, CAPTCHA verification, webhook
 * signature checks) historically degraded to an INSECURE default when their
 * backing secret was absent — convenient for dev/CI, dangerous if a production
 * env is ever misconfigured. This helper centralizes the "is this production?"
 * decision so those paths can fail closed in prod while staying frictionless in
 * dev/test.
 *
 * `ENVIRONMENT` (the Cloudflare wrangler var) is the primary signal:
 * "production" on the prod worker, "development" on the deployed dev worker.
 * We CANNOT use `NODE_ENV` alone — OpenNext builds BOTH the prod and the dev
 * workers with `NODE_ENV="production"`, so the deployed dev worker
 * (dev.makeitcompound.com) would be misclassified as production and start
 * failing closed on secrets it intentionally omits (e.g. Turnstile). That
 * misclassification is exactly what 500'd the dev worker on 2026-06-03.
 *
 * Fall back to `NODE_ENV` only when `ENVIRONMENT` is unset — i.e. Jest
 * ("test" → false) and local builds — so those stay frictionless.
 */
export function isProduction(): boolean {
  if (process.env.ENVIRONMENT) return process.env.ENVIRONMENT === "production";
  return process.env.NODE_ENV === "production";
}

/**
 * Whether outbound external messaging — transactional email (Resend, via
 * `trackedSend`) and native push (FCM, via `dispatchPushIfTokens`) — should be
 * SUPPRESSED. We only ever want the production worker reaching real inboxes and
 * devices; the deployed dev worker (dev.makeitcompound.com) must not email or
 * push real users while we test against live-shaped data.
 *
 * Scope is the DEPLOYED non-prod worker only — keyed off `ENVIRONMENT` being
 * present AND not "production". Jest and local builds leave `ENVIRONMENT` unset
 * (see isProduction's note), so the test suite and local runs are unaffected,
 * and prod (`ENVIRONMENT=production`) always sends.
 *
 * Escape hatch: set `ALLOW_DEV_OUTBOUND=true` on the dev worker to re-enable
 * sends temporarily (e.g. to verify an email template end to end on dev).
 *
 * NOTE: this does NOT touch Supabase magic-link / OTP auth emails — those are
 * sent by Supabase, not through `trackedSend`, so dev sign-in keeps working.
 */
export function suppressOutboundMessaging(environment?: string): boolean {
  if (process.env.ALLOW_DEV_OUTBOUND === "true") return false;
  // Prefer an explicitly-passed value: the consumer worker is a plain Worker
  // (not OpenNext), so it reads `env.ENVIRONMENT` off its binding rather than
  // relying on process.env being populated. The main worker passes nothing and
  // falls back to process.env.ENVIRONMENT.
  const envVal = environment ?? process.env.ENVIRONMENT;
  return !!envVal && envVal !== "production";
}
