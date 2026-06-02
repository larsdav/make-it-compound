import { Configuration, PlaidApi, PlaidEnvironments, type Products } from "plaid";
import {
  CircuitBreaker,
  CircuitOpenError,
  RequestTimeoutError,
  withResilience,
  getPlaidResilienceConfig,
  type CircuitBreakerSnapshot,
} from "@/lib/resilience";

// ── Client factory ────────────────────────────────────────────────────────────

/**
 * Plaid API client. Reads creds from env at call time so missing values
 * fail loudly only when an endpoint actually hits Plaid (lets the rest of
 * the site build/run without Plaid configured).
 */
export function createPlaidClient() {
  const clientId = process.env.PLAID_CLIENT_ID;
  const secret   = process.env.PLAID_SECRET;
  const env      = process.env.PLAID_ENV ?? "sandbox";

  if (!clientId || !secret) {
    throw new Error("Missing PLAID_CLIENT_ID or PLAID_SECRET in env.");
  }

  const basePath =
    env === "production"  ? PlaidEnvironments.production  :
    env === "development" ? PlaidEnvironments.development :
                            PlaidEnvironments.sandbox;

  return new PlaidApi(
    new Configuration({
      basePath,
      baseOptions: {
        headers: {
          "PLAID-CLIENT-ID": clientId,
          "PLAID-SECRET":    secret,
        },
      },
    })
  );
}

/**
 * Plaid products requested in Link config.
 *
 *   • transactions  — /transactions/sync, billed per connected account/mo
 *   • investments          — /investments/holdings/get + HOLDINGS:DEFAULT_UPDATE
 *                            webhook. Listed under `additional_consented_products`
 *                            (NOT `products`) so existing Items don't have to
 *                            re-link to gain broker support, while new Link
 *                            sessions can connect Fidelity/Schwab/Vanguard etc.
 *                            Plaid bills the holdings product only on accounts
 *                            that actually serve investment data (~$0.10/mo each).
 *   • recurring_transactions — /transactions/recurring/get — Plaid's own
 *                            recurring-stream detection. $0.15/connected
 *                            account/month on top of transactions. Gated by
 *                            PLAID_RECURRING_ENABLED. Results stored in the
 *                            recurring_streams table (compound-ledger) and used
 *                            to enrich lib/recurring.ts rather than replace it.
 *
 * Investment TRANSACTIONS (buy/sell/dividend) are intentionally NOT yet
 * wired — see CLAUDE.md "Out of Scope" + the TODO in lib/plaid/investments.ts.
 */
export const PLAID_PRODUCTS                       = ["transactions"] as const;
export const PLAID_COUNTRY_CODES                  = ["US"] as const;

/**
 * Build the `additional_consented_products` list for /link/token/create.
 *
 * Only products that are (a) valid as a Link-time consent product AND (b)
 * enabled on the Plaid account may appear here — an invalid/unsupported value
 * makes Plaid reject the ENTIRE request with INVALID_PRODUCT (HTTP 400), not
 * just that one product.
 *
 * - `investments` IS a valid consent product; gated behind PLAID_INVESTMENTS_ENABLED.
 * - `recurring_transactions` is NOT valid here. Recurring data is derived from
 *   the `transactions` product and read via /transactions/recurring/get (driven
 *   by the RECURRING_TRANSACTIONS webhook + syncRecurringStreams). It must never
 *   be requested at Link time, regardless of PLAID_RECURRING_ENABLED.
 *
 * Regression this guards against (2026-06-02): `recurring_transactions` was
 * hardcoded into this list, so every "add account" click returned
 * INVALID_PRODUCT → surfaced as a 502.
 */
export function additionalConsentedProducts(flags: {
  PLAID_INVESTMENTS_ENABLED?: string;
}): Products[] {
  const out: string[] = [];
  if (flags.PLAID_INVESTMENTS_ENABLED === "true") out.push("investments");
  return out as Products[];
}

// ── Circuit breaker singleton ─────────────────────────────────────────────────

/**
 * Module-level circuit breaker for Plaid. State is per-isolate (not shared
 * across serverless instances). See resilience.ts for full explanation.
 */
const plaidCircuitBreaker = new CircuitBreaker({ name: "plaid", threshold: 5, resetMs: 60_000 });

export function getPlaidCircuitBreakerSnapshot(): CircuitBreakerSnapshot {
  // Refresh threshold / resetMs from env each time so tuning takes effect
  // without a redeploy.
  const { cbThreshold, cbResetMs } = getPlaidResilienceConfig();
  plaidCircuitBreaker.reconfigure(cbThreshold, cbResetMs);
  return plaidCircuitBreaker.snapshot();
}

// ── Error classification ──────────────────────────────────────────────────────

export type PlaidErrorCategory =
  | "needs_reauth"      // ITEM_LOGIN_REQUIRED — user must reconnect
  | "institution_down"  // INSTITUTION_DOWN / INSTITUTION_NOT_RESPONDING
  | "rate_limited"      // RATE_LIMIT_EXCEEDED / HTTP 429
  | "invalid_request"   // INVALID_REQUEST / INVALID_INPUT — programming error
  | "transient"         // 5xx server error — retryable
  | "circuit_open"      // Our own circuit breaker fired
  | "timeout"           // Our own timeout fired
  | "unknown";

export interface PlaidErrorInfo {
  category: PlaidErrorCategory;
  errorCode: string;
  errorType: string;
  userMessage: string;
  retryable: boolean;
}

const USER_MESSAGES: Record<string, string> = {
  ITEM_LOGIN_REQUIRED:
    "Your bank connection needs to be re-authorized. Please reconnect your account.",
  ITEM_NOT_FOUND:
    "Bank connection not found — it may have been disconnected.",
  ACCESS_NOT_GRANTED:
    "Access to this bank was not granted. Please reconnect your account.",
  INSTITUTION_DOWN:
    "Your bank is temporarily unavailable. Please try again in a few minutes.",
  INSTITUTION_NOT_RESPONDING:
    "Your bank is not responding right now. Please try again shortly.",
  RATE_LIMIT_EXCEEDED:
    "Too many requests to your bank. Please wait a moment and try again.",
};

const DEFAULT_USER_MESSAGE =
  "A banking connection error occurred. Please try again or contact support.";

/** Extract and classify a Plaid SDK or network error. */
export function classifyPlaidError(error: unknown): PlaidErrorInfo {
  // Our own sentinel errors
  if (error instanceof CircuitOpenError) {
    return {
      category:    "circuit_open",
      errorCode:   "CIRCUIT_OPEN",
      errorType:   "RESILIENCE",
      userMessage: "Your bank connection is temporarily paused while we recover from errors. Please try again in a minute.",
      retryable:   false,
    };
  }
  if (error instanceof RequestTimeoutError) {
    return {
      category:    "timeout",
      errorCode:   "REQUEST_TIMEOUT",
      errorType:   "RESILIENCE",
      userMessage: "The request to your bank timed out. Please try again.",
      retryable:   true,
    };
  }

  // Plaid SDK errors arrive as Axios errors with a structured response.
  const axiosErr = error as {
    response?: {
      status?: number;
      data?: { error_code?: string; error_type?: string };
    };
    code?: string; // Node network errors (ECONNRESET, ENOTFOUND, etc.)
  };

  const httpStatus = axiosErr?.response?.status;
  const errorCode  = axiosErr?.response?.data?.error_code  ?? "UNKNOWN";
  const errorType  = axiosErr?.response?.data?.error_type  ?? "UNKNOWN";
  const nodeCode   = axiosErr?.code ?? "";

  // Network-level failure (no HTTP response)
  if (!httpStatus && (nodeCode || error instanceof TypeError)) {
    return {
      category:    "transient",
      errorCode:   nodeCode || "NETWORK_ERROR",
      errorType:   "NETWORK",
      userMessage: DEFAULT_USER_MESSAGE,
      retryable:   true,
    };
  }

  let category: PlaidErrorCategory;
  let retryable = false;

  if (
    errorCode === "ITEM_LOGIN_REQUIRED" ||
    errorCode === "ITEM_NOT_FOUND" ||
    errorCode === "ACCESS_NOT_GRANTED"
  ) {
    category = "needs_reauth";
    retryable = false;
  } else if (
    errorCode === "INSTITUTION_DOWN" ||
    errorCode === "INSTITUTION_NOT_RESPONDING"
  ) {
    category = "institution_down";
    retryable = true;
  } else if (errorCode === "RATE_LIMIT_EXCEEDED" || httpStatus === 429) {
    category = "rate_limited";
    retryable = true;
  } else if (errorType === "INVALID_REQUEST" || errorType === "INVALID_INPUT") {
    category = "invalid_request";
    retryable = false;
  } else if (httpStatus && httpStatus >= 500) {
    category = "transient";
    retryable = true;
  } else {
    category = "unknown";
    retryable = false;
  }

  return {
    category,
    errorCode,
    errorType,
    userMessage: USER_MESSAGES[errorCode] ?? DEFAULT_USER_MESSAGE,
    retryable,
  };
}

/** Returns true if the error should trigger a retry attempt. */
function isPlaidRetryable(error: unknown): boolean {
  // Never retry if our circuit-breaker fired — it's already waiting.
  if (error instanceof CircuitOpenError) return false;
  return classifyPlaidError(error).retryable;
}

// ── callPlaid — main public wrapper ──────────────────────────────────────────

/**
 * Wraps any Plaid API call with:
 *   • Per-call timeout (PLAID_REQUEST_TIMEOUT_MS, default 10 s)
 *   • Exponential back-off retry for transient / rate-limit errors
 *     (PLAID_RETRY_MAX attempts, PLAID_RETRY_BASE_DELAY_MS base delay)
 *   • Circuit breaker that opens after PLAID_CIRCUIT_BREAKER_THRESHOLD
 *     consecutive failures and resets after PLAID_CIRCUIT_BREAKER_RESET_MS
 *
 * Usage:
 *   const { data } = await callPlaid(() => plaid.linkTokenCreate({ ... }));
 *
 * Throws a classified PlaidErrorInfo-enriched error on permanent failure.
 * Callers can use `classifyPlaidError(err)` to get a user-safe message.
 */
export async function callPlaid<T>(fn: () => Promise<T>): Promise<T> {
  const { maxAttempts, baseDelayMs, maxDelayMs, timeoutMs } = getPlaidResilienceConfig();

  return withResilience(fn, plaidCircuitBreaker, {
    timeoutMs,
    maxAttempts,
    baseDelayMs,
    maxDelayMs,
    isRetryable: isPlaidRetryable,
  });
}

/**
 * Graceful degradation helper.
 *
 * Runs fn() through callPlaid(). If Plaid is unavailable (circuit open,
 * timeout, institution down, rate-limited), calls fallback() instead of
 * throwing so the caller can return cached data to the user.
 *
 * Non-retryable errors (needs_reauth, invalid_request) are re-thrown so
 * the caller can surface the right UI (e.g. reconnect banner).
 */
export async function callPlaidWithFallback<T>(
  fn: () => Promise<T>,
  fallback: (info: PlaidErrorInfo) => T | Promise<T>,
): Promise<T> {
  try {
    return await callPlaid(fn);
  } catch (err) {
    const info = classifyPlaidError(err);
    if (
      info.category === "needs_reauth" ||
      info.category === "invalid_request"
    ) {
      throw err; // Caller must handle — these won't self-heal
    }
    return fallback(info);
  }
}
