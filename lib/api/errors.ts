/**
 * The API error-response CONTRACT (Gap 7).
 *
 * Every `/api/*` route returns errors as `{ error, code?, issues? }` — built
 * via `apiError()` in lib/api-error.ts (re-exported here so new routes can
 * import the helpers and the schema from one place). This file holds the Zod
 * schema for that wire shape so clients (web fetch helpers, tests) can parse
 * an error body defensively, and so the shape itself is pinned by a test
 * (__tests__/lib/api-errors.test.ts) instead of convention alone.
 *
 * Rules (also in lib/api-error.ts):
 *   • `error` is user-safe copy — no stack frames, env names, or internal IDs.
 *   • `code` is a STABLE machine-readable slug clients branch on. Codes are
 *     part of the mobile contract — never rename one once shipped.
 *   • `issues` is reserved for Zod flatten() output on 400s (or, for a few
 *     documented codes like `stale_buckets`, a string[] payload).
 */

import { z } from "zod";

export {
  apiError,
  unauthorized,
  forbidden,
  notFound,
  badRequest,
  rateLimited,
  serverError,
  type ApiErrorOptions,
} from "@/lib/api-error";

/** Wire shape of every structured API error response. */
export const apiErrorResponseSchema = z.object({
  error:  z.string().min(1),
  code:   z.string().min(1).optional(),
  issues: z.unknown().optional(),
}).passthrough(); // `extra` fields (e.g. stepUpUrl) are allowed by apiError()

export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;

/**
 * Parse an unknown response body into the error shape, tolerating anything —
 * a legacy `{ message }` body, HTML from an edge error page, or null. Never
 * throws; returns null when the body isn't a structured API error.
 */
export function parseApiErrorBody(body: unknown): ApiErrorResponse | null {
  const parsed = apiErrorResponseSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

/**
 * Stable error codes of the budget-method system (Sprints 1–5 + gap prompts),
 * collected so client code can branch on a typed constant instead of a string
 * literal. NEVER rename a member — mobile branches on these slugs.
 */
export const METHOD_ERROR_CODES = {
  /** 403 — coach has allow_client_choice OFF; method changes are coach-only. */
  coachControlsMethod: "coach_controls_method",
  /** 400 — requested method is the active setup's method already. */
  sameMethod:          "same_method",
  /** 400 — custom requires a coach with an active template. */
  methodUnavailable:   "method_unavailable",
  /** 404 — no such archived setup for this user. */
  notFound:            "not_found",
  /** 403 — archived by coach reset / never completed; not client-restorable. */
  notRestorable:       "not_restorable",
  /** 403 — archived more than 12 months ago; only "start fresh" remains. */
  setupExpired:        "setup_expired",
  /** 400 — archived row's method ≠ the active incomplete setup's method. */
  methodMismatch:      "method_mismatch",
  /** 409 — the new setup was already completed; nothing to restore over. */
  alreadyComplete:     "already_complete",
  /** 409 — custom snapshot references coach-removed buckets (force to override). */
  staleBuckets:        "stale_buckets",
  /** 403 — household partners follow the owner's budget; owner-only mutation. */
  ownerOnly:           "owner_only",
  /** 409 — budget income is synced from the profile take-home (household-
   *  summed); edit it in Settings, not on the setup. */
  incomeSynced:        "income_synced",
} as const;

/** Stable error codes for household-invite creation and redemption (Gap 7). */
export const HOUSEHOLD_INVITE_ERROR_CODES = {
  invalidToken:      "invalid_token",
  alreadyRedeemed:   "already_redeemed",
  expired:           "expired",
  ownInvite:         "own_invite",
  householdFull:     "household_full",
  alreadyInHousehold: "already_in_household",
  selfInvite:        "self_invite",
  tooManyPending:    "too_many_pending",
} as const;

export type HouseholdInviteErrorCode =
  (typeof HOUSEHOLD_INVITE_ERROR_CODES)[keyof typeof HOUSEHOLD_INVITE_ERROR_CODES];
