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
