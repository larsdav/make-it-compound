/**
 * Pre-launch signup gate.
 *
 * Self-serve account creation — consumer signup (magic-link + password) AND
 * coach application — is CLOSED in production until launch. There is no payment
 * provider live yet (Stripe was removed; Paddle awaits MoR approval), so the
 * marketing site shows a "coming soon" state and every account-creation server
 * path fails closed with `SIGNUPS_CLOSED_MESSAGE`.
 *
 * Controlled by `SIGNUPS_ENABLED` (see CLAUDE.md). Resolution:
 *   - `SIGNUPS_ENABLED` explicitly set ("true"/"1"/"yes" | anything else) → honored.
 *   - unset → OPEN everywhere EXCEPT production, so dev/CI/jest/the demo seed are
 *     unaffected and the prod worker is locked the moment this deploys. At launch,
 *     set `SIGNUPS_ENABLED=true` on the prod worker to open the doors (no code deploy).
 *
 * Keyed off ENVIRONMENT (NOT NODE_ENV): OpenNext builds both workers with
 * NODE_ENV="production", so only ENVIRONMENT distinguishes the prod worker from
 * the deployed dev worker — same rule as schemas/env.ts.
 */
export function signupsEnabled(): boolean {
  const explicit = process.env.SIGNUPS_ENABLED;
  if (explicit != null && explicit.trim() !== "") {
    const v = explicit.trim().toLowerCase();
    return v === "true" || v === "1" || v === "yes";
  }
  const isProd = process.env.ENVIRONMENT
    ? process.env.ENVIRONMENT === "production"
    : process.env.NODE_ENV === "production";
  return !isProd;
}

/** User-facing copy when account creation is closed. */
export const SIGNUPS_CLOSED_MESSAGE =
  "Sign-ups aren't open yet — Make It Compound is launching soon. Check back shortly.";
