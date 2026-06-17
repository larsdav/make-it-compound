/**
 * Thin observability shim.
 *
 *   captureException(err, context?)   structured error capture
 *   captureMessage(msg, level?, ctx?) structured info/warn capture
 *
 * Both route through the structured `logger` (lib/log.ts), which already
 * forwards warn/error events to Sentry — directly on the consumer worker
 * (wrapped in @sentry/cloudflare's withSentry) and over the CONSUMER service
 * binding from the main worker. So a call here lands in Sentry today; the
 * payload shape below just keeps every capture consistent for grouping.
 *
 * Why this shim still exists rather than calling Sentry directly: the main
 * worker can't bundle @sentry/nextjs (its @sentry/node + @opentelemetry/*
 * deps don't resolve under OpenNext's esbuild — see instrumentation.ts), so
 * the logger-forward path is the only main-worker route to Sentry. Going
 * through `logger` keeps callers off the SDK and on one seam.
 *
 * Convention: use these instead of bare `console.error` for anything that
 * should land on the dashboard. `console.log` for everyday tracing is fine.
 */

import { logger } from "@/lib/log";

const log = logger.child({ module: "observability" });

export interface ObservabilityContext {
  /** Stable per-request id (e.g. the audit log row id). */
  requestId?: string;
  /** User id, when available — never includes PII like email. */
  userId?:    string | null;
  /** Route or component name, e.g. "api/coach/billing/checkout". */
  source?:    string;
  /** Explicit Sentry grouping key. Use when the stack trace is the WRONG
   *  grouping axis — e.g. AI summary failures group per budget method
   *  (['ai_summary_failure', method]) so a Plan Ahead prompt regression is
   *  visible separately from a zero-based one (Gap 7). */
  fingerprint?: string[];
  /** Free-form extra fields. Will be JSON-stringified — keep it small. */
  extra?:     Record<string, unknown>;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v));
  } catch {
    return String(value);
  }
}

export function captureException(err: unknown, context: ObservabilityContext = {}): void {
  const payload = {
    level:     "error" as const,
    timestamp: new Date().toISOString(),
    source:    context.source ?? "unknown",
    userId:    context.userId ?? null,
    requestId: context.requestId,
    fingerprint: context.fingerprint,
    error:     err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : { value: err },
    extra:     context.extra,
  };
  // Route through the structured logger so log shippers / Sentry's
  // attachLogs() integration see a consistent shape.
  log.error("capture_exception", { payload: safeStringify(payload) });
}

export type LogLevel = "info" | "warn" | "error";

export function captureMessage(message: string, level: LogLevel = "info", context: ObservabilityContext = {}): void {
  const payload = {
    level,
    timestamp: new Date().toISOString(),
    source:    context.source ?? "unknown",
    userId:    context.userId ?? null,
    requestId: context.requestId,
    fingerprint: context.fingerprint,
    message,
    extra:     context.extra,
  };
  const fn = level === "error" ? log.error : level === "warn" ? log.warn : log.info;
  fn("capture_message", { payload: safeStringify(payload) });
}

