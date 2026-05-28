/**
 * Structured JSON logger for the Make It Compound app.
 *
 * Why this file exists: CLAUDE.md bans `console.log` in production. Workers
 * tail (`wrangler tail`) is the project's primary log surface until Sentry
 * lands at paid-user GA. To make tail output actually useful — and to give
 * us a single seam to swap in Sentry/OTel later — every log goes through
 * `logger` instead of `console` directly. ESLint enforces this via
 * `no-console: error` with this module as the only allow-listed caller.
 *
 * Shape:
 *   logger.warn("meeting-cadence.resend_missing", { coachId: "..." })
 *   → { lvl: "warn", ts: "...Z", evt: "meeting-cadence.resend_missing", coachId: "..." }
 *
 * Errors expand automatically:
 *   logger.error("plaid.sync_failed", { itemId, err })
 *   → { ..., err: { name, msg, stack? } }
 *
 * Sensitive keys (token / secret / password / encryption / access) are
 * redacted recursively before emit so we never leak Plaid access tokens
 * or service-role keys into tail.
 *
 * Levels map to the right console method so wrangler tail / the browser
 * devtools keep their severity colouring.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Record<string, unknown>;

const SENSITIVE_KEY = /token|secret|password|encryption|access_key|api[_-]?key|cookie|authorization/i;

const PROD = (() => {
  try { return process.env.NODE_ENV === "production"; } catch { return true; }
})();

function redact(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      msg:  value.message,
      ...(PROD ? {} : { stack: value.stack }),
    };
  }
  if (typeof value !== "object") return value;
  if (seen.has(value as object)) return "[Circular]";
  seen.add(value as object);

  if (Array.isArray(value)) return value.map((v) => redact(v, seen));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redact(v, seen);
    }
  }
  return out;
}

function emit(level: LogLevel, base: LogFields, event: string, fields?: LogFields): void {
  const merged: LogFields = {
    ...redact(base)   as LogFields,
    ...(fields ? (redact(fields) as LogFields) : {}),
  };
  const line = { lvl: level, ts: new Date().toISOString(), evt: event, ...merged };
  const serialised = safeStringify(line);
  switch (level) {
    case "debug": (globalThis.console).debug(serialised); break;
    case "info":  (globalThis.console).info(serialised);  break;
    case "warn":  (globalThis.console).warn(serialised);  break;
    case "error": (globalThis.console).error(serialised); break;
  }
  // Forward warn/error to Sentry in production. info/debug stay console-only —
  // Sentry's quota is finite and high-volume info logs would burn through it.
  // The forward is best-effort: if Sentry isn't initialised in this runtime
  // (e.g. the standalone queue-consumer worker, which doesn't load Next's
  // instrumentation), captureMessage/captureException no-op silently.
  if (PROD && (level === "warn" || level === "error")) {
    forwardToSentry(level, event, merged);
  }
}

function forwardToSentry(level: "warn" | "error", event: string, fields: LogFields): void {
  try {
    // Lazy require so dev / test paths that never hit prod don't pay the
    // module-load cost, and so missing-init contexts don't crash on import.
    const Sentry = requireSentry();
    if (!Sentry) return;

    const { err, module: mod, ...rest } = fields as { err?: unknown; module?: string } & LogFields;
    const tags: Record<string, string> = { evt: event };
    if (typeof mod === "string") tags.module = mod;

    const errIsError = err instanceof Error;

    if (level === "error" && errIsError) {
      Sentry.captureException(err, {
        level: "error",
        tags,
        extra: rest,
      });
      return;
    }
    Sentry.captureMessage(event, {
      level: level === "warn" ? "warning" : "error",
      tags,
      extra: { ...rest, ...(err !== undefined ? { err } : {}) },
    });
  } catch {
    // Never let logging itself throw — the original event is already on the
    // console via the switch above, so we've not lost the signal.
  }
}

type SentryShape = {
  captureException: (err: unknown, ctx?: unknown) => void;
  captureMessage:   (msg: string, ctx?: unknown) => void;
};

// Dynamic-import resolved through a one-shot getter so that runtimes
// where neither Sentry SDK is bundled (e.g. test) don't crash at module
// load. We try `@sentry/cloudflare` first (used by the standalone
// queue-consumer worker — wrapped by `withSentry` in queue-consumer.ts),
// then fall back to `@sentry/nextjs` (used by the main Next.js worker,
// inited in sentry.server.config.ts / sentry.edge.config.ts). Both SDKs
// share `@sentry/core` under the hood, so once either one's `init` /
// `withSentry` has set up the active client, calling captureException
// from the OTHER package would also route correctly — but loading the
// correct one keeps bundles lean.
let cachedSentry: SentryShape | null | undefined;
function requireSentry(): SentryShape | null {
  if (cachedSentry !== undefined) return cachedSentry;
  cachedSentry = null;
  // Browser: skip entirely — @sentry/nextjs is loaded by instrumentation-
  // client.ts at boot and pulling either SDK in here causes webpack to drag
  // node:async_hooks into the client bundle via @sentry/cloudflare.
  if (typeof window !== "undefined") return null;
  // webpackIgnore + computed specifier keeps webpack from statically
  // analysing the dynamic import. Server-only code paths (Workers + Node)
  // resolve the module at runtime via the platform loader.
  void (async () => {
    const cf  = "@sentry/cloudflare";
    const nxt = "@sentry/nextjs";
    try {
      const mod = await import(/* webpackIgnore: true */ cf);
      cachedSentry = mod as unknown as SentryShape;
      return;
    } catch { /* not bundled in this runtime — try Next.js */ }
    try {
      const mod = await import(/* webpackIgnore: true */ nxt);
      cachedSentry = mod as unknown as SentryShape;
    } catch { /* neither available — stay null */ }
  })();
  return cachedSentry;
}

function safeStringify(obj: unknown): string {
  try {
    return JSON.stringify(obj);
  } catch {
    return JSON.stringify({ lvl: "error", evt: "log.serialise_failed" });
  }
}

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event:  string, fields?: LogFields): void;
  warn(event:  string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /**
   * Returns a new logger with the given fields merged into every emission.
   * Use at module scope: `const log = logger.child({ module: "plaid.sync" })`.
   */
  child(fields: LogFields): Logger;
}

function makeLogger(base: LogFields): Logger {
  return {
    debug: (e, f) => emit("debug", base, e, f),
    info:  (e, f) => emit("info",  base, e, f),
    warn:  (e, f) => emit("warn",  base, e, f),
    error: (e, f) => emit("error", base, e, f),
    child: (extra) => makeLogger({ ...base, ...extra }),
  };
}

export const logger: Logger = makeLogger({});
