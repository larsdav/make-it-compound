/**
 * Retry utilities for Supabase operations.
 *
 * The Supabase client returns { data, error } tuples instead of throwing, so
 * standard withRetry() doesn't work directly. These helpers bridge the gap.
 *
 * Configuration (all optional — defaults shown):
 *   SUPABASE_RETRY_MAX           2     Max retry attempts
 *   SUPABASE_RETRY_BASE_DELAY_MS 300   Base back-off delay in ms
 *   SUPABASE_REQUEST_TIMEOUT_MS  8000  Per-call timeout in ms
 *
 * Usage — wrap any Supabase query that returns a { data, error } tuple:
 *
 *   const { data, error } = await retrySupabase(() =>
 *     supabase.from("accounts").select("id, name")
 *   );
 */

import { withRetry, withTimeout, getSupabaseResilienceConfig } from "@/lib/resilience";

export interface SupabaseResult<T> {
  data: T | null;
  error: { message: string; code?: string; details?: string } | null;
}

/** Returns true if the Supabase error looks like a transient network / connection problem. */
function isTransientSupabaseError(error: { message: string; code?: string } | null): boolean {
  if (!error) return false;
  const msg  = error.message.toLowerCase();
  const code = (error.code ?? "").toUpperCase();

  return (
    // PostgREST gateway / upstream errors
    code === "PGRST502" ||
    code === "PGRST503" ||
    // Generic network signals in the message
    msg.includes("fetch failed") ||
    msg.includes("network") ||
    msg.includes("connection") ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("enotfound") ||
    msg.includes("socket hang up")
  );
}

/**
 * Wraps a Supabase query with exponential back-off retry for transient errors.
 * Non-transient errors (constraint violations, RLS denials, not-found) are
 * returned immediately without retrying.
 */
export async function retrySupabase<T>(
  fn: () => Promise<SupabaseResult<T>>,
): Promise<SupabaseResult<T>> {
  const { maxAttempts, baseDelayMs } = getSupabaseResilienceConfig();

  return withRetry(
    async () => {
      const result = await fn();
      // Treat transient Supabase errors as thrown exceptions so withRetry can catch them.
      if (result.error && isTransientSupabaseError(result.error)) {
        throw new Error(result.error.message);
      }
      return result;
    },
    {
      maxAttempts,
      baseDelayMs,
      maxDelayMs: 5_000,
      // isRetryable is always true here because we only throw on transient errors above.
    },
  );
}

/**
 * Like retrySupabase() but also applies a per-call timeout.
 * Use for queries that could hang (e.g. large table scans, webhook processing).
 */
export async function retrySupabaseWithTimeout<T>(
  fn: () => Promise<SupabaseResult<T>>,
): Promise<SupabaseResult<T>> {
  const { maxAttempts, baseDelayMs, timeoutMs } = getSupabaseResilienceConfig();

  return withRetry(
    async () => {
      const result = await withTimeout(fn, timeoutMs);
      if (result.error && isTransientSupabaseError(result.error)) {
        throw new Error(result.error.message);
      }
      return result;
    },
    {
      maxAttempts,
      baseDelayMs,
      maxDelayMs: 5_000,
    },
  );
}
