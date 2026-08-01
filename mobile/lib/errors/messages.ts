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
  // Apple IAP verify (stable slugs from /api/billing/apple/verify, 0149).
  // NB: the verify route's 404 reuses the slug `transaction_not_found`, which
  // already carries transactions-screen copy above — PlanPicker overrides the
  // copy inline for the purchase context instead of forking the slug.
  apple_not_configured:  "In-app purchases aren't available right now. Please try again later.",
  unknown_product:       "That product isn't available. Update the app and try again.",
  wrong_account:         "This purchase belongs to a different Compound account. Sign in with the account that made it.",
  family_shared:         "Family-shared purchases aren't supported. Each household member signs in to the shared Compound account instead.",
  provider_conflict:     "You already have an active subscription billed on the web, so this purchase wasn't applied. Contact support if you were charged.",
  apple_unavailable:     "The App Store couldn't be reached. Your purchase is safe — try again shortly.",
  // Google Play verify (stable slugs from /api/billing/google/verify; shares
  // transaction_not_found / unknown_product / wrong_account /
  // provider_conflict with the Apple route above).
  google_not_configured: "In-app purchases aren't available right now. Please try again later.",
  google_unavailable:    "Google Play couldn't be reached. Your purchase is safe — try again shortly.",
  purchase_pending:      "Your payment is still processing. You'll get access automatically as soon as Google Play confirms it.",
  store_billed:          "Your subscription is billed through the app store on your phone — manage it there.",
  // Plan switch (monthly↔annual) — stable slugs from /api/billing/change-plan
  no_active_subscription: "Start a paid plan first to switch between monthly and annual.",
  same_plan:              "You're already on that plan.",
  price_missing:          "Plan changes aren't available right now. Please try again later.",
  // Budget cover flow (stable slugs mobile depends on — never renamed)
  same_category:        "Pick two different categories to move money between.",
  missing_from:         "Pick a category to move money from.",
  missing_to:           "Pick a category to move money to.",
  insufficient:         "That category doesn't have enough left to cover this.",
  // Budget methods (Gap 3 — stable slugs from the method/setup routes)
  owner_only:           "Your partner manages this budget — they can make this change.",
  method_locked:        "Your coach has chosen your budgeting method.",
  coach_controls_method: "Your coach manages your budget method — bring it up in your next session.",
  method_unavailable:   "That method isn't available right now.",
  already_complete:     "Your budget setup is already complete.",
  income_missing:       "Add your monthly income first.",
  income_synced:        "Your budget income comes from the take-home income on your profile — update it there.",
  income_mismatch:      "Your category budgets need to add up to exactly your income.",
  percentages_invalid:  "The three percentages need to add up to exactly 100.",
  allocation_mismatch:  "Your bucket targets need to line up with your income.",
  targets_invalid:      "One of the bucket targets didn't look right. Reload and try again.",
  no_coach_template:    "Your coach hasn't published their custom framework yet.",
  not_restorable:       "That setup can't be restored.",
  setup_expired:        "Your previous setup has expired — it's been more than 12 months. Start fresh with a new setup.",
  same_method:          "That's already your budget method.",
  stale_buckets:        "Your coach's framework has changed since you last used it.",
  category_not_found:   "That category no longer exists. Pull to refresh and try again.",
  bucket_not_found:     "That bucket no longer exists. Pull to refresh and try again.",
  setup_not_found:      "Your budget setup couldn't be found. Pull to refresh and try again.",
  method_mismatch:      "That setup belongs to a different budget method.",
  // Bucket → goal/debt links (migration 0099)
  target_not_linkable:  "That goal or debt is tied to a connected account and updates automatically — no link needed.",
  link_not_found:       "That link was already removed. Pull to refresh and try again.",
  // Plaid connect (stable slug from /api/plaid/exchange — per-household cap)
  account_cap_reached:  "You've reached the maximum number of connected accounts for your household. Disconnect one before adding another, or contact support.",
  // Compound Plus gate (stable slug from any Plus-only surface — 402)
  plus_required:        "This is a Compound Plus feature. Upgrade to unlock it.",
  // Home-value (AVM) — stable slugs from the home-value routes
  address_not_found:    "We couldn't find a home value for that address. Double-check it and try again.",
  invalid_address:      "That address doesn't look valid. Check it and try again.",
  provider_unavailable: "Home value lookups are temporarily unavailable. Please try again later.",
  provider_busy:        "Home value lookups are busy right now. Try again in a moment.",
  // Cross-member de-dup — normally handled inline with a skip/connect-anyway
  // prompt; this is the fallback copy if it ever reaches messageForError.
  household_duplicate:  "A household member already connected this account — it's already in your shared view.",
  // Transfer-pair review (stable slugs from /api/transactions/transfer-pairs)
  pair_not_found:        "That suggestion was already handled. Pull to refresh.",
  transaction_not_found: "That transaction could not be found. Pull to refresh and try again.",
  // Forecast planned events (stable slug from /api/forecast/planned-events)
  event_cap_reached:     "You've hit the limit of 100 planned events. Remove one to add another.",
  // Household invites (Gap 7 — stable slugs from /api/household/invite)
  self_invite:          "You can't invite yourself — enter your partner's email instead.",
  too_many_pending:     "You can share your budget with one partner at a time. Remove a pending invitation before sending another.",
  household_full:       "This household is full, so a new invite can't be sent or accepted.",
  already_in_household: "You're already sharing a budget. You can only be in one household at a time.",
  // HSA vault (migration 0144 — stable slugs from /api/hsa/reimbursables)
  already_tagged:  "This transaction is already in the HSA vault.",
  bad_transaction: "That transaction can't hold an HSA claim.",
  bad_amount:      "The eligible amount can't exceed the transaction amount.",
  bad_attachment:  "That attachment doesn't belong to this transaction.",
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
