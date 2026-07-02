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
 *   • `issues` is reserved for Zod validation-failure detail on 400s. By
 *     convention most routes pass the raw `ZodError.issues` array (each a
 *     full `ZodIssue` — code/path/message); a minority instead pass
 *     `ZodError.flatten()` (`{formErrors, fieldErrors}`). Both shapes land in
 *     the same `issues` field — this contract does not pin which one a given
 *     route uses, so a client parsing `issues` defensively must not assume
 *     either shape. (For a few documented codes like `stale_buckets`,
 *     `issues` instead carries a plain string[] payload, unrelated to Zod.)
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

/**
 * Stable error codes for coach-sponsored client seats (2026-06-12 repricing).
 * Mirrors `SponsorErrorCode` in lib/coach/sponsorship.ts — never rename.
 */
export const SPONSORSHIP_ERROR_CODES = {
  /** 403 — coach sub isn't active/trialing. */
  noActiveCoachSubscription: "no_active_coach_subscription",
  /** 400 — the target isn't an actively-connected client of this coach. */
  notConnectedClient:        "not_connected_client",
  /** 409 — the client already has an active sponsorship (any coach). */
  alreadySponsored:          "already_sponsored",
  /** 409 — overage seat needed but seat billing isn't configured / no paid sub. */
  seatBillingUnavailable:    "seat_billing_unavailable",
  /** 402 — overage seat's immediate proration charge was declined. */
  seatPaymentFailed:         "seat_payment_failed",
  /** 409 — overage seat needed but the coach is on a trial (can't bill yet). */
  trialOverageBlocked:       "trial_overage_blocked",
  /** 404 — revoke called for a client this coach doesn't sponsor. */
  notSponsored:              "not_sponsored",
} as const;

export type SponsorshipErrorCode =
  (typeof SPONSORSHIP_ERROR_CODES)[keyof typeof SPONSORSHIP_ERROR_CODES];

/**
 * Stable error codes for coach payments (invoicing — v1 track-only).
 * Mobile branches on these slugs — never rename. See
 * docs/coach-payments-v1-design.md and specs/coach-payments.md.
 */
export const COACH_PAYMENT_ERROR_CODES = {
  /** 400 — the target isn't an actively-connected client of this coach. */
  notConnectedClient: "not_connected_client",
  /** 409 — invoice references a service that's been archived (soft-deleted). */
  serviceArchived:    "service_archived",
  /** 409 — the action requires a draft invoice but it's already sent/paid/void. */
  invoiceNotDraft:    "invoice_not_draft",
  /** 409 — mark-paid/void on an invoice that's already in a terminal state. */
  alreadyPaid:        "already_paid",
  /** 404 — invoice id not found for this coach. */
  invoiceNotFound:    "invoice_not_found",
  /** 400 — a recurring service was missing/!had an interval (validation guard). */
  invalidRecurring:   "invalid_recurring",
  /** 402 — coach payments is a Pro-plan feature; this coach isn't on Pro. */
  paymentsNotOnPlan:  "payments_not_on_plan",
} as const;

export type CoachPaymentErrorCode =
  (typeof COACH_PAYMENT_ERROR_CODES)[keyof typeof COACH_PAYMENT_ERROR_CODES];
