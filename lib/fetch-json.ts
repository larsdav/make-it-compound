/**
 * Client-side fetch with a timeout and opt-in retry.
 *
 * Why this exists: a bare `fetch()` only rejects on a *network* failure — if
 * the server accepts the connection but never responds, the promise hangs
 * forever, and so does any spinner gated on it (the try/catch never fires).
 * `fetchWithTimeout` bounds that with `AbortSignal.timeout`. `fetchJson` layers
 * on JSON parsing + a typed result, and `withRetry` adds bounded exponential
 * backoff for *idempotent* calls so a single dropped packet self-heals instead
 * of surfacing as a hard failure the user must redo by hand.
 *
 * IMPORTANT — retry safety: only retry idempotent requests. GET is always safe.
 * A POST is safe to retry ONLY when the server dedups it (idempotency key) or
 * the operation is naturally idempotent. `fetchJson` therefore does NOT retry
 * by default; pass `retries` explicitly and only when you know it's safe. Never
 * retry a payment/charge/irreversible-write POST.
 *
 * Retries fire on: a thrown fetch (network/timeout) or a 5xx / 429 response.
 * Never on a 4xx (the request itself is wrong — retrying won't help).
 */

export class FetchTimeoutError extends Error {
  constructor(public readonly url: string, public readonly timeoutMs: number) {
    super(`Request to ${url} timed out after ${timeoutMs}ms`);
    this.name = "FetchTimeoutError";
  }
}

export interface FetchJsonOptions extends Omit<RequestInit, "signal"> {
  /** Abort + reject after this many ms. Default 15000. */
  timeoutMs?: number;
  /**
   * Number of ADDITIONAL attempts on a retryable failure (network/timeout/5xx/
   * 429). Default 0 (no retry). Only set > 0 for idempotent requests — see the
   * module note. Total attempts = retries + 1.
   */
  retries?: number;
  /** Base backoff in ms; doubles each attempt (+ jitter). Default 300. */
  retryBackoffMs?: number;
  /** Caller's own abort signal — composed with the internal timeout signal. */
  signal?: AbortSignal;
}

/**
 * `fetch` that rejects with `FetchTimeoutError` if the response doesn't arrive
 * within `timeoutMs`. Composes the caller's signal (if any) with the timeout so
 * either can abort.
 */
export async function fetchWithTimeout(
  input: string,
  { timeoutMs = 15_000, signal, ...init }: { timeoutMs?: number; signal?: AbortSignal } & RequestInit = {},
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  // AbortSignal.any composes multiple signals; fall back to the timeout signal
  // alone where the caller passed none (or the runtime lacks `any`).
  const composed =
    signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([signal, timeoutSignal])
      : (signal ?? timeoutSignal);

  try {
    return await fetch(input, { ...init, signal: composed });
  } catch (err) {
    // A timeout abort surfaces as an AbortError / TimeoutError DOMException —
    // normalise it to a typed error the caller can branch on, but only when the
    // CALLER didn't abort (their abort should propagate as-is).
    if (
      timeoutSignal.aborted &&
      !(signal?.aborted) &&
      err instanceof DOMException &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      throw new FetchTimeoutError(input, timeoutMs);
    }
    throw err;
  }
}

export interface FetchJsonResult<T> {
  ok: boolean;
  status: number;
  /** Parsed JSON body, or null when the body was empty / unparseable. */
  data: T | null;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Fetch + parse JSON with a timeout and optional retry.
 *
 * Resolves with `{ ok, status, data }` for any HTTP response (including 4xx/
 * 5xx — inspect `ok`/`status`). Rejects only when the request can't complete
 * after all attempts (network error / timeout). `data` is null on an empty or
 * non-JSON body rather than throwing, so callers don't need a second try/catch
 * around `.json()`.
 */
export async function fetchJson<T = unknown>(
  input: string,
  options: FetchJsonOptions = {},
): Promise<FetchJsonResult<T>> {
  const { timeoutMs = 15_000, retries = 0, retryBackoffMs = 300, signal, ...init } = options;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchWithTimeout(input, { timeoutMs, signal, ...init });

      // Retry server-side transient failures, but only if we have attempts
      // left. A 4xx is the caller's problem — never retried.
      if (isRetryableStatus(res.status) && attempt < retries) {
        await sleep(backoff(retryBackoffMs, attempt));
        continue;
      }

      const data = await res
        .json()
        .then((j) => j as T)
        .catch(() => null); // empty / non-JSON body → null, not a throw
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      lastErr = err;
      // The caller's own abort is intentional — don't swallow it in a retry loop.
      if (signal?.aborted) throw err;
      if (attempt < retries) {
        await sleep(backoff(retryBackoffMs, attempt));
        continue;
      }
      throw err;
    }
  }
  // Unreachable (the loop either returns or throws), but satisfies the compiler.
  throw lastErr ?? new Error("fetchJson: exhausted attempts");
}

/** Exponential backoff with full jitter to avoid synchronised retries. */
function backoff(baseMs: number, attempt: number): number {
  const ceiling = baseMs * 2 ** attempt;
  return Math.random() * ceiling;
}
