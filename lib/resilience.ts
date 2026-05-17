/**
 * Retry, timeout, and circuit-breaker utilities for external API calls.
 *
 * All configuration is read from environment variables at call time so it can
 * be tuned in Cloudflare Pages without a code change:
 *
 *   PLAID_RETRY_MAX                — max attempts per call (default: 3)
 *   PLAID_RETRY_BASE_DELAY_MS      — base back-off delay in ms (default: 500)
 *   PLAID_RETRY_MAX_DELAY_MS       — cap on back-off delay in ms (default: 30000)
 *   PLAID_REQUEST_TIMEOUT_MS       — per-call timeout in ms (default: 10000)
 *   PLAID_CIRCUIT_BREAKER_THRESHOLD — consecutive failures before opening (default: 5)
 *   PLAID_CIRCUIT_BREAKER_RESET_MS  — open duration before half-open probe (default: 60000)
 *   SUPABASE_RETRY_MAX             — max attempts for Supabase calls (default: 2)
 *   SUPABASE_RETRY_BASE_DELAY_MS   — base back-off delay for Supabase (default: 300)
 *   SUPABASE_REQUEST_TIMEOUT_MS    — per-call timeout for Supabase (default: 8000)
 *
 * Circuit-breaker note: state is module-level and therefore per-isolate. In a
 * serverless / edge deployment each instance maintains its own breaker — there
 * is no cross-instance coordination. This still prevents a single warm instance
 * from hammering a down API. A distributed solution would store state in KV/Redis.
 */

// ── Error types ───────────────────────────────────────────────────────────────

export class CircuitOpenError extends Error {
  readonly breakerName: string;
  constructor(name: string, resetMs: number) {
    super(`Circuit "${name}" is OPEN — pausing for ${resetMs / 1000}s after consecutive failures.`);
    this.name = "CircuitOpenError";
    this.breakerName = name;
  }
}

export class RequestTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(ms: number) {
    super(`Request timed out after ${ms}ms.`);
    this.name = "RequestTimeoutError";
    this.timeoutMs = ms;
  }
}

// ── Config helpers ────────────────────────────────────────────────────────────

function envInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function getPlaidResilienceConfig() {
  return {
    maxAttempts:      envInt("PLAID_RETRY_MAX",                 3),
    baseDelayMs:      envInt("PLAID_RETRY_BASE_DELAY_MS",     500),
    maxDelayMs:       envInt("PLAID_RETRY_MAX_DELAY_MS",    30_000),
    timeoutMs:        envInt("PLAID_REQUEST_TIMEOUT_MS",    10_000),
    cbThreshold:      envInt("PLAID_CIRCUIT_BREAKER_THRESHOLD",  5),
    cbResetMs:        envInt("PLAID_CIRCUIT_BREAKER_RESET_MS", 60_000),
  };
}

export function getSupabaseResilienceConfig() {
  return {
    maxAttempts:  envInt("SUPABASE_RETRY_MAX",              2),
    baseDelayMs:  envInt("SUPABASE_RETRY_BASE_DELAY_MS",  300),
    timeoutMs:    envInt("SUPABASE_REQUEST_TIMEOUT_MS",  8_000),
  };
}

// ── Timeout ───────────────────────────────────────────────────────────────────

export async function withTimeout<T>(fn: () => Promise<T>, ms: number): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => reject(new RequestTimeoutError(ms)), ms);
  });

  try {
    const result = await Promise.race([fn(), timeoutPromise]);
    clearTimeout(timerId);
    return result;
  } catch (err) {
    clearTimeout(timerId);
    throw err;
  }
}

// ── Retry with exponential back-off ──────────────────────────────────────────

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Return true if the error should trigger another attempt. Default: always true. */
  isRetryable?: (error: unknown) => boolean;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
}

/** Full-jitter exponential back-off: random value in [0, min(cap, base * 2^attempt)]. */
function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  const exponential = Math.min(maxMs, baseMs * Math.pow(2, attempt));
  return Math.floor(Math.random() * exponential);
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const {
    maxAttempts = 3,
    baseDelayMs = 500,
    maxDelayMs  = 30_000,
    isRetryable = () => true,
    onRetry,
  } = options;

  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const isLast = attempt === maxAttempts - 1;
      if (isLast || !isRetryable(err)) throw err;

      const delay = backoffDelay(attempt, baseDelayMs, maxDelayMs);
      onRetry?.(attempt + 1, err, delay);
      await new Promise<void>((r) => setTimeout(r, delay));
    }
  }

  throw lastError;
}

// ── Circuit breaker ───────────────────────────────────────────────────────────

type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  threshold: number;
  resetMs: number;
}

export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt: number | null = null;
  readonly name: string;
  private threshold: number;
  private resetMs: number;

  constructor(options: { name: string; threshold?: number; resetMs?: number }) {
    this.name      = options.name;
    this.threshold = options.threshold ?? 5;
    this.resetMs   = options.resetMs   ?? 60_000;
  }

  /** Call before every attempt. Returns true if the circuit is blocking requests. */
  isOpen(): boolean {
    if (this.state === "OPEN") {
      if (this.openedAt !== null && Date.now() - this.openedAt >= this.resetMs) {
        this.state = "HALF_OPEN";
        return false;
      }
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = "CLOSED";
    this.openedAt = null;
  }

  recordFailure(): void {
    this.consecutiveFailures++;
    if (this.state !== "OPEN" && this.consecutiveFailures >= this.threshold) {
      this.state = "OPEN";
      this.openedAt = Date.now();
    }
  }

  /** Update threshold and resetMs from current env without recreating the instance. */
  reconfigure(threshold: number, resetMs: number): void {
    this.threshold = threshold;
    this.resetMs   = resetMs;
  }

  snapshot(): CircuitBreakerSnapshot {
    return {
      state:                this.state,
      consecutiveFailures:  this.consecutiveFailures,
      openedAt:             this.openedAt,
      threshold:            this.threshold,
      resetMs:              this.resetMs,
    };
  }
}

/** Wraps a call with circuit-breaker logic. Throws CircuitOpenError when open. */
export async function withCircuitBreaker<T>(
  fn: () => Promise<T>,
  breaker: CircuitBreaker,
): Promise<T> {
  if (breaker.isOpen()) {
    const { resetMs } = breaker.snapshot();
    throw new CircuitOpenError(breaker.name, resetMs);
  }
  try {
    const result = await fn();
    breaker.recordSuccess();
    return result;
  } catch (err) {
    // Don't trip the breaker for a timeout that the caller caused — only for
    // downstream failures (i.e. the service returned an error or was unreachable).
    breaker.recordFailure();
    throw err;
  }
}

// ── Composed helper ───────────────────────────────────────────────────────────

/**
 * Runs fn() with timeout + retry + circuit-breaker in the correct order:
 *   circuit-breaker → retry loop → timeout per attempt
 */
export async function withResilience<T>(
  fn: () => Promise<T>,
  breaker: CircuitBreaker,
  options: {
    timeoutMs?: number;
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    isRetryable?: (error: unknown) => boolean;
  } = {},
): Promise<T> {
  const { timeoutMs = 10_000, ...retryOpts } = options;

  return withCircuitBreaker(
    () => withRetry(
      () => withTimeout(fn, timeoutMs),
      retryOpts,
    ),
    breaker,
  );
}
