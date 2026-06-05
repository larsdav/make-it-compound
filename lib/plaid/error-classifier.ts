/**
 * Plaid error triage — decides whether to retry a `/transactions/refresh`-
 * style call, with what backoff, and whether the user must reauthenticate.
 *
 * The classifier never calls Plaid itself; it just inspects the error code
 * + recent error history (from `plaid_item_errors` in compound-audit) and
 * returns a decision. The Plaid queue consumer enforces it.
 *
 * AI-assisted classification (for unknown codes) is intentionally left as a
 * follow-up — see lib/ai/categorize.ts pattern. This file is pure rules so
 * it works without Workers AI being wired up.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";

const log = logger.child({ module: "plaid.error-classifier" });

// Codes where retrying never helps — user must take action.
const NON_RETRIABLE = new Set([
  "ITEM_LOGIN_REQUIRED",
  "INVALID_CREDENTIALS",
  "INVALID_MFA",
  "INSTITUTION_NO_LONGER_SUPPORTED",
  "USER_PERMISSION_REVOKED",
  "ACCESS_NOT_GRANTED",
  "ITEM_NOT_FOUND",
]);

// Codes that will resolve on their own with backoff.
const RETRIABLE_WITH_BACKOFF = new Set([
  "INSTITUTION_DOWN",
  "INSTITUTION_NOT_RESPONDING",
  "INSTITUTION_NOT_AVAILABLE",
  "RATE_LIMIT_EXCEEDED",
  "PLANNED_MAINTENANCE",
  "INTERNAL_SERVER_ERROR",
]);

export interface PlaidErrorRow {
  error_code: string;
  created_at: string;
}

export interface PlaidErrorInput {
  error_code: string;
  error_message: string;
}

export interface RetryDecision {
  shouldRetry: boolean;
  retryAfterHours: number;
  /** True when the user needs to re-authenticate (drives in-app banner + email). */
  shouldNotifyUser: boolean;
  reason: string;
}

/**
 * Classify a Plaid error. Pulls recent error history for the same Item
 * to inform backoff decisions. Pure rules — no AI call.
 */
export async function classifyPlaidError(
  error: PlaidErrorInput,
  itemId: string,
): Promise<RetryDecision> {
  if (NON_RETRIABLE.has(error.error_code)) {
    const decision = {
      shouldRetry: false,
      retryAfterHours: 0,
      shouldNotifyUser: true,
      reason: `non_retriable:${error.error_code}`,
    };
    log.warn("plaid_error_classified", { itemId, errorCode: error.error_code, ...decision });
    return decision;
  }

  const env = await getEnvAsync();
  const { results: history } = await env.DB_AUDIT
    .prepare(
      `SELECT error_code, created_at FROM plaid_item_errors
       WHERE item_id = ?
       ORDER BY created_at DESC
       LIMIT 5`,
    )
    .bind(itemId)
    .all<PlaidErrorRow>();
  const recent = history ?? [];

  if (RETRIABLE_WITH_BACKOFF.has(error.error_code)) {
    const attempts = recent.filter((e) => e.error_code === error.error_code).length;
    const backoffHours = Math.min(Math.pow(2, attempts), 48);
    const decision = {
      shouldRetry: true,
      retryAfterHours: backoffHours,
      shouldNotifyUser: false,
      reason: `retriable_with_backoff:${error.error_code}:attempt_${attempts}`,
    };
    log.info("plaid_error_classified", { itemId, errorCode: error.error_code, attempts, ...decision });
    return decision;
  }

  // Unknown code — conservative default. AI augmentation lives in a later phase.
  if (recent.length < 2) {
    const decision = {
      shouldRetry: true,
      retryAfterHours: 4,
      shouldNotifyUser: false,
      reason: "insufficient_history",
    };
    log.info("plaid_error_classified", { itemId, errorCode: error.error_code, ...decision });
    return decision;
  }

  // If we've seen unknown errors repeatedly within 24h, back off hard.
  const recentSame = recent.filter((e) => e.error_code === error.error_code).length;
  if (recentSame >= 3) {
    const decision = {
      shouldRetry: false,
      retryAfterHours: 0,
      shouldNotifyUser: true,
      reason: `unknown_error_repeated:${error.error_code}`,
    };
    log.warn("plaid_error_classified", { itemId, errorCode: error.error_code, recentSame, ...decision });
    return decision;
  }

  const decision = {
    shouldRetry: true,
    retryAfterHours: 12,
    shouldNotifyUser: false,
    reason: `unknown_error_conservative_retry:${error.error_code}`,
  };
  log.info("plaid_error_classified", { itemId, errorCode: error.error_code, ...decision });
  return decision;
}

/** Append an entry to plaid_item_errors. Best-effort; never throws. */
export async function recordPlaidError(input: {
  itemId: string;
  userId: string;
  errorCode: string;
  errorMessage?: string;
  retryDecision: "retried" | "skipped" | "user_notified";
}): Promise<void> {
  try {
    const env = await getEnvAsync();
    await env.DB_AUDIT
      .prepare(
        `INSERT INTO plaid_item_errors
           (id, item_id, user_id, error_code, error_message, retry_decision)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.itemId,
        input.userId,
        input.errorCode,
        input.errorMessage ?? null,
        input.retryDecision,
      )
      .run();
  } catch (err) {
    log.warn("plaid_error_audit_write_failed", { itemId: input.itemId, err });
  }
}
