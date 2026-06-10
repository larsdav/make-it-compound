/**
 * User-facing error copy for the mobile app — the RN mirror of the web's
 * lib/errors/messages.ts contract: never show a raw provider error or a
 * code slug; log/Sentry get the detail, the user gets a constant.
 *
 * `ApiError.code` slugs are stable (lib/api-error.ts on the server) —
 * branch on them here, never on message text.
 */

import { ApiError } from "../api";

/** Generic fallbacks, keyed loosely by HTTP class. */
export const GENERIC_ERRORS = {
  fallback:       "Something went wrong. Please try again.",
  network:        "Couldn't reach Compound. Check your connection and try again.",
  sessionExpired: "Your session has expired. Please sign in again.",
  noPermission:   "You don't have permission to do that.",
  notFound:       "The requested item could not be found.",
  rateLimited:    "Too many requests. Give it a moment and try again.",
} as const;

/** Copy for specific stable `code` slugs the mobile app branches on. */
export const CODE_MESSAGES: Record<string, string> = {
  unauthorized:         GENERIC_ERRORS.sessionExpired,
  forbidden:            GENERIC_ERRORS.noPermission,
  not_found:            GENERIC_ERRORS.notFound,
  rate_limited:         GENERIC_ERRORS.rateLimited,
  bad_request:          "That didn't look right. Check the values and try again.",
  // Billing
  no_customer:          "No billing record yet. Start your subscription on the web first.",
  billing_unconfigured: "Billing is temporarily unavailable. Please try again later.",
  // Budget cover flow (stable slugs mobile depends on — never renamed)
  same_category:        "Pick two different categories to move money between.",
  missing_from:         "Pick a category to move money from.",
  missing_to:           "Pick a category to move money to.",
  insufficient:         "That category doesn't have enough left to cover this.",
};

/**
 * One place to turn any thrown error into display copy. ApiError gets the
 * slug map → HTTP-class fallback; everything else (TypeError from fetch on
 * a dead connection, etc.) reads as a network problem.
 */
export function messageForError(err: unknown): string {
  if (err instanceof ApiError) {
    const byCode = CODE_MESSAGES[err.code];
    if (byCode) return byCode;
    if (err.status === 401) return GENERIC_ERRORS.sessionExpired;
    if (err.status === 403) return GENERIC_ERRORS.noPermission;
    if (err.status === 404) return GENERIC_ERRORS.notFound;
    if (err.status === 429) return GENERIC_ERRORS.rateLimited;
    return GENERIC_ERRORS.fallback;
  }
  if (err instanceof TypeError) return GENERIC_ERRORS.network;
  return GENERIC_ERRORS.fallback;
}
