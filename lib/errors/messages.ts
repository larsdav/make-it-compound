/**
 * User-facing error message constants.
 *
 * Every message follows the same formula:
 *   1. What happened (plain English, no jargon, no raw codes)
 *   2. What it means for the user (data? access?)
 *   3. What to do next (one actionable step, or "no action needed")
 *
 * Rules:
 *  - Display sites import from here instead of hardcoding strings, so copy
 *    is reviewable in one place and never drifts per-surface.
 *  - NEVER put a raw provider error (Plaid/Paddle/Supabase/D1) in any of
 *    these. Raw detail goes to logs/Sentry via lib/log — the user gets the
 *    constant. (Plaid-specific copy lives in the USER_MESSAGES map in
 *    lib/plaid.ts, keyed by Plaid error code — same rules apply there.)
 *  - Keep these `as const` so call sites stay typed as string literals.
 */

/** Generic fallbacks — used by toUserMessage() in lib/errors.ts. */
export const GENERIC_ERRORS = {
  fallback:        "Something went wrong. Please try again.",
  duplicate:       "That value already exists. Please use a different one.",
  referenced:      "This item is referenced elsewhere and cannot be changed.",
  notFound:        "The requested item could not be found.",
  noPermission:    "You don't have permission to do that.",
  sessionExpired:  "Your session has expired. Please sign in again.",
  network:         "Network error. Please check your connection and try again.",
  /** Client-side catch when a Server Action throws (dropped connection). */
  unreachable:     "Couldn't reach the server. Check your connection and try again.",
  /**
   * The tab is running an older build than the worker, so its Server Action
   * ids no longer exist server-side (lib/errors/stale-deployment.ts).
   * Deliberately does NOT say "try again" — retrying can never work.
   */
  staleDeployment: "A new version of Compound was just released, so this tab is out of date. Reload the page and try that again — nothing was lost.",
} as const;

/** Magic-link sign-in failures — rendered on /login from the error code. */
export const AUTH_LINK_ERRORS: Record<string, string> = {
  link_invalid:       "That sign-in link couldn't be verified. Request a new one below.",
  link_expired:       "That sign-in link expired. Links are valid for 1 hour — request a new one below.",
  link_already_used:  "That sign-in link has already been used. Request a fresh one below.",
  link_cross_browser: "Open the email in the same browser where you requested the link. If your mail app previews links, open it in a real browser tab and request a new one below.",
  link_state_lost:    "Your browser dropped the secure session for that link. Open this page in a normal (non-incognito) tab in the same browser, then request a new one.",
  missing_code:       "The sign-in link was incomplete. Please request a new one.",
  // Password sign-in (POST /auth/password). Deliberately the same message
  // for wrong-password and unknown-email — anti-enumeration.
  invalid_credentials:   "That email and password don't match. Try again, or sign in with an email link instead.",
  password_rate_limited: "Too many sign-in attempts. Wait a few minutes and try again, or use an email link.",
  captcha_failed:        "We couldn't verify you're human. Refresh the page and try again.",
};

export const AUTH_ERRORS = {
  linkFallback:  "Something went wrong. Please try signing in again.",
  codeInvalid:   "Code is invalid or has expired. Request a new one.",
  tooManyTries:  "Too many attempts. Please wait a few minutes.",
  tooManySends:  "Too many requests. Please wait a few minutes and try again.",
} as const;

/**
 * Copy for an auth send that got rate-limited.
 *
 * Supabase's own message used to be returned verbatim to the user — either
 * "For security purposes, you can only request this after 41 seconds" (their
 * voice, not ours) or, for a plain 429, the bare "email rate limit exceeded",
 * which is provider jargon with no guidance and leaks that the limit is on our
 * mail sending. The retry window was already being parsed out of that string
 * into a `retryAfterSec` field that nothing ever rendered, so the precision was
 * paid for and thrown away. This pairs our copy with their precision.
 *
 * @param retryAfterSec seconds to wait (from parseRetryAfterSeconds), or null
 *                      when the provider didn't say.
 */
export function authRateLimitMessage(retryAfterSec?: number | null): string {
  if (retryAfterSec == null || retryAfterSec <= 0) return AUTH_ERRORS.tooManySends;
  if (retryAfterSec < 60) {
    return `Too many attempts. Try again in ${retryAfterSec} second${retryAfterSec === 1 ? "" : "s"}.`;
  }
  const minutes = Math.ceil(retryAfterSec / 60);
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/** Coach workspace — notes, action items, messages, proposals. */
export const COACH_ERRORS = {
  noteEmpty:        "The note is empty — write something before saving.",
  noteTooLong:      "This note is too long to save. Shorten it to under 20,000 characters.",
  noteSaveFailed:   "Your note couldn't be saved. Check your connection and try again — your draft is still here.",
  noteUpdateFailed: "Your changes couldn't be saved. Check your connection and try again — your edits are still here.",
  noteDeleteFailed: "The note couldn't be deleted. Try again in a moment — nothing was changed.",
  actionItemSaveFailed:   "The action item couldn't be saved. Check your connection and try again.",
  actionItemUpdateFailed: "The change couldn't be saved. Check your connection and try again.",
  messageSendFailed:      "Your message couldn't be sent. Check your connection and try again — your draft is still here.",
  proposalSaveFailed:     "The goal proposal couldn't be saved. Check your connection and try again.",
  goalCreateFailed:       "The goal couldn't be created. Try again — nothing was saved.",
  inviteCreateFailed:     "The invitation couldn't be created. Try again in a moment.",
  inviteEmailFailed:      "The invitation was created, but the email didn't send. Copy the invite link from your invitations list and share it directly.",
  inviteAlreadyAccepted:  "This client has already accepted your invitation and is connected to your account.",
  applySaveFailed:        "Your application couldn't be submitted. Nothing was lost — please try again, and contact support if it keeps failing.",
  approveFailed:          "The approval didn't go through. No changes were made — try again.",
  rejectFailed:           "The rejection didn't go through. No changes were made — try again.",
} as const;

/** Consumer app surfaces. */
export const APP_ERRORS = {
  billSaveFailed:    "The bill couldn't be saved. Check your connection and try again.",
  emailSendFailed:   "The email couldn't be sent. Your data is unchanged — try again in a few minutes.",
  bankSaveFailed:    "We connected your bank but couldn't save it. Please try again.",
} as const;

/** Household sharing surfaces. */
export const HOUSEHOLD_ERRORS = {
  ownerOnly:
    "This budget is managed by your household's account owner. Ask them to make this change — you can still see everything and sort transactions.",
  ownerCannotLeave:
    "As the household owner you can't leave your own household. Remove members instead, from Settings → Household.",
  leaveFailed:
    "Leaving the household didn't go through. Nothing changed — try again in a moment.",
  partnerOfClient:
    "This person already shares a household budget with one of your clients, so they're covered by that client's coaching relationship.",
} as const;

/** Billing surfaces. */
export const BILLING_ERRORS = {
  paymentFailed:
    "Your payment didn't go through. Check that your card details are current — your access continues until the end of the period already paid for.",
  checkoutFailed:
    "We couldn't start the checkout. Nothing was charged — try again in a moment.",
  // Stable code `store_billed` (0149) — the sub is billed by an app store.
  storeBilled:
    "Your subscription is billed through the app store on your phone, so it can't be changed here. Manage it in the App Store on iPhone or Google Play on Android.",
} as const;
