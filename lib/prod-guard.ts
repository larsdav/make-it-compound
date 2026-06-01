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
 * `NODE_ENV` is the signal: OpenNext/Next set it to "production" on the
 * deployed Cloudflare workers and "test" under Jest. Dev (`next dev`) and
 * preview builds run with it unset or "development".
 */
export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}
