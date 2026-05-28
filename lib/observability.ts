/**
 * Thin observability shim.
 *
 *   captureException(err, context?)   structured error capture
 *   captureMessage(msg, level?, ctx?) structured info/warn capture
 *
 * Today: writes to console with consistent shape.
 * Tomorrow: swap the body of `captureException` / `captureMessage` for
 *           `Sentry.captureException(...)` after `npm i @sentry/nextjs`
 *           and adding `Sentry.init({ dsn: process.env.SENTRY_DSN })`
 *           to `instrumentation.ts`. One file changes.
 *
 * Why not @sentry/nextjs right now?
 *   • Adds ~80 KB to every client bundle even on routes that never throw.
 *   • The official wrapper plugin mutates next.config.ts and currently
 *     conflicts with our `withBundleAnalyzer` wrapper.
 *   • For a pre-launch project the highest-ROI move is *consistent error
 *     shape* (so a future Sentry hook-up captures useful payloads). That's
 *     what this module enforces.
 *
 * Convention: callers should use these instead of bare `console.error`
 * for anything that would benefit from being on a future dashboard.
 * `console.log` for everyday tracing remains fine.
 */

import { logger } from "@/lib/log";

const log = logger.child({ module: "observability" });

export interface ObservabilityContext {
  /** Stable per-request id (e.g. the audit log row id). */
  requestId?: string;
  /** User id, when available — never includes PII like email. */
  userId?:    string | null;
  /** Route or component name, e.g. "api/coach/stripe/checkout". */
  source?:    string;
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
    message,
    extra:     context.extra,
  };
  const fn = level === "error" ? log.error : level === "warn" ? log.warn : log.info;
  fn("capture_message", { payload: safeStringify(payload) });
}

/**
 * Future hook-up: when you install @sentry/nextjs and want this module to
 * route through Sentry, replace the two function bodies above with:
 *
 *   import * as Sentry from "@sentry/nextjs";
 *
 *   export function captureException(err, ctx = {}) {
 *     Sentry.captureException(err, { contexts: { app: ctx }, user: { id: ctx.userId } });
 *   }
 *   export function captureMessage(msg, level = "info", ctx = {}) {
 *     Sentry.captureMessage(msg, { level, contexts: { app: ctx }, user: { id: ctx.userId } });
 *   }
 *
 * Then add `instrumentation.ts` at the project root:
 *
 *   export async function register() {
 *     if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {
 *       const Sentry = await import("@sentry/nextjs");
 *       Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 0.1 });
 *     }
 *   }
 *
 * The env schema already accepts SENTRY_DSN, so no further config plumbing
 * is required. Total change once you're ready: ~20 lines.
 */
