import Link from "next/link";
import type { HouseholdInviteErrorCode } from "@/lib/api/errors";

/**
 * Household-invite redemption failed (Gap 7). Redemption happens silently
 * during the magic-link callback (lib/auth/post-login.ts), so the failure is
 * surfaced as a banner on the next dashboard render via the
 * `?household_invite_error=<code>` query param. All of these are EXPECTED
 * states (never logged to Sentry); copy per code follows the Gap-7 spec.
 */
const COPY: Record<HouseholdInviteErrorCode, { headline: string; body: string }> = {
  expired: {
    headline: "This invite has expired",
    body:     "Budget invites are valid for 7 days. Ask the person who invited you to send a new one.",
  },
  already_redeemed: {
    headline: "This invite was already used",
    body:     "This invitation has already been accepted. If that wasn't you, ask the person who invited you to send a new one.",
  },
  already_in_household: {
    headline: "You're already sharing a budget",
    body:     "You're currently sharing a household budget. You can only be in one household at a time — leave your current household first if you'd like to join a different one.",
  },
  invalid_token: {
    headline: "We couldn't find that invite",
    body:     "The invite link didn't match anything on our end. Ask the person who invited you to send a fresh one.",
  },
  own_invite: {
    headline: "That's your own invite",
    body:     "You sent this invitation, so there's nothing to accept — share the link with your partner instead.",
  },
  household_full: {
    headline: "This household is full",
    body:     "The household you were invited to has reached its member limit, so the invite can't be accepted.",
  },
  // Creation-side codes — included so one component covers the whole family
  // (the invite FORM shows these inline; the banner never receives them).
  self_invite: {
    headline: "You can't invite yourself",
    body:     "Enter your partner's email address instead.",
  },
  too_many_pending: {
    headline: "You've already invited a partner",
    body:     "You can share your budget with one partner at a time. Remove a pending invitation before sending another.",
  },
};

const FALLBACK = {
  headline: "That invite didn't work",
  body:     "Something about the invitation couldn't be verified. Ask the person who invited you to send a new one.",
};

export default function HouseholdInviteError({
  reason,
  showDashboardLink = false,
}: {
  reason: string;
  showDashboardLink?: boolean;
}) {
  const copy = (COPY as Record<string, { headline: string; body: string }>)[reason] ?? FALLBACK;
  return (
    <div
      role="alert"
      className="rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-5 py-4"
    >
      <p className="text-sm font-bold text-amber-900 dark:text-amber-200">{copy.headline}</p>
      <p className="text-sm text-amber-800 dark:text-amber-200/90 leading-relaxed mt-0.5">{copy.body}</p>
      {showDashboardLink && reason === "already_in_household" && (
        <Link
          href="/app"
          className="inline-block mt-2 text-sm font-semibold text-amber-900 dark:text-amber-200 underline underline-offset-2"
        >
          Go to my dashboard
        </Link>
      )}
    </div>
  );
}
