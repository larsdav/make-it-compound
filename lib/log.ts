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

// Redact secrets AND recipient PII (email addresses) from tail logs / Sentry.
// `e[-_]?mail(?!_?id)` matches email/e-mail/recipientEmail but NOT the opaque
// `email_id` / `emailId` (provider message ids, useful for debugging and not
// PII). `recipient` covers the deliverability-webhook recipient field.
const SENSITIVE_KEY = /token|secret|password|encryption|access_key|api[_-]?key|cookie|authorization|e[-_]?mail(?!_?id)|recipient/i;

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
  // Capture the ORIGINAL thrown value (call-site `err` wins over a base/child
  // `err`) BEFORE redaction runs. redact() turns an Error into a plain
  // { name, msg } object and strips the stack in production — great for keeping
  // the tail line terse, but it destroys the two things Sentry needs most:
  // the real message and the stack trace. We pass this raw reference straight
  // to forwardToSentry so Issues get a proper title + stack, while the console
  // line below still uses the fully-redacted copy.
  const rawErr =
    fields && "err" in fields ? fields.err
    : base   && "err" in base ? base.err
    : undefined;

  const merged: LogFields = {
    ...redact(base)   as LogFields,
    ...(fields ? (redact(fields) as LogFields) : {}),
  };
  const line = { lvl: level, ts: new Date().toISOString(), evt: event, ...merged };
  const serialised = safeStringify(line);
  // TEMPORARY (2026-06-16): suppress debug + info in deployed builds. Every
  // console.* line is shipped to Sentry via the Cloudflare Workers Logs
  // `sentry-logs` OTLP destination (wrangler[.consumer].jsonc observability),
  // which has no per-level filter — so the only lever to stop debug/info from
  // reaching Sentry is to not emit them. Cost: deployed `wrangler tail` loses
  // these two levels too. warn/error still flow to tail + Sentry. Remove this
  // gate (or move to a real OTLP-side filter) when reinstating verbose logs.
  if (PROD && (level === "debug" || level === "info")) {
    // dropped from console → never enters Workers Logs → never hits Sentry
  } else {
    switch (level) {
      case "debug": (globalThis.console).debug(serialised); break;
      case "info":  (globalThis.console).info(serialised);  break;
      case "warn":  (globalThis.console).warn(serialised);  break;
      case "error": (globalThis.console).error(serialised); break;
    }
  }
  // Forward info/warn/error to Sentry Logs (Sentry.logger.*). debug
  // stays console-only — it's intended for noisy local-dev tracing.
  // The forward is best-effort: if no SDK is initialised and no CONSUMER
  // binding is wired, the calls silently no-op.
  //
  // No PROD gate. The previous process.env.NODE_ENV check was unreliable
  // on Workers (build-time injection didn't always surface). Sentry's own
  // `enabled` flag (set from DSN presence at withSentry init time) is the
  // authoritative dev/CI gate.
  if (level === "error") {
    forwardToSentry(event, merged, rawErr);
  }
}

/**
 * Forward error events to Sentry as Issues (captureException).
 *
 * Logs/traces now reach Sentry via Cloudflare's native OTLP export
 * (wrangler.jsonc observability.destinations). This path only handles
 * what OTLP can't: grouping errors as deduplicated Issues with stack traces.
 *
 *   • Consumer worker: an active @sentry/cloudflare client exists (set up
 *     by `withSentry`), so we call captureException directly.
 *   • Main worker: @sentry/nextjs can't be bundled (Node-only deps), so we
 *     POST to the consumer's /__sentry-forward handler over the service binding.
 *
 * Both paths are fire-and-forget via ctx.waitUntil and catch their own errors.
 */
function forwardToSentry(
  event: string,
  fields: LogFields,
  rawErr?: unknown,
): void {
  if (typeof window !== "undefined") return;
  // Only forward when there's an actual error to make an Issue from.
  if (rawErr === undefined || rawErr === null) return;

  const { module: mod, ...rest } = fields as { module?: string } & LogFields;
  const tags: Record<string, string> = { evt: event };
  if (typeof mod === "string") tags.module = mod;
  const userId = typeof rest.userId === "string" ? rest.userId
    : typeof rest.userId === "number" ? String(rest.userId)
    : undefined;
  const user = userId ? { id: userId } : undefined;
  // Explicit grouping key (Gap 7): a `fingerprint: string[]` log field
  // overrides stack-trace grouping — e.g. AI summary failures group per
  // budget method so per-method prompt regressions are visible.
  const fingerprint = Array.isArray(rest.fingerprint) && rest.fingerprint.every((f) => typeof f === "string")
    ? (rest.fingerprint as string[])
    : undefined;

  const work = (async () => {
    try {
      // IMPORTANT: use a string literal so esbuild statically bundles this for
      // the consumer worker. The webpackIgnore comment prevents webpack from
      // bundling it in the main worker, where it falls through to forwardViaConsumer.
      const Sentry = await import(/* webpackIgnore: true */ "@sentry/cloudflare")
        .catch(() => null) as null | {
          getClient: () => unknown;
          captureException: (err: unknown, ctx?: unknown) => void;
        };

      if (Sentry && Sentry.getClient()) {
        if (rawErr instanceof Error) {
          Sentry.captureException(rawErr, { level: "error", tags, extra: rest, user, fingerprint });
        } else {
          const detail = stringifyErr(rawErr);
          const synth = new Error(`${event}: ${detail}`);
          synth.name = "LoggedError";
          Sentry.captureException(synth, { level: "error", tags, extra: { ...rest, originalErr: detail }, user, fingerprint });
        }
        return;
      }

      // Main worker — forward to the consumer via service binding.
      await forwardViaConsumer(event, fields, rawErr);
    } catch {
      // Never let logging itself throw.
    }
  })();

  // Wire the floating promise through ctx.waitUntil where available, so
  // the Worker isolate stays alive long enough for the Sentry flush to
  // ship. Without this, fire-and-forget inside `void (async () => ...)()`
  // gets killed when the originating handler returns — and Sentry logs
  // silently disappear even though Issues land (Issues use a separate
  // flush path that withSentry handles automatically).
  //
  // Static-import would drag @opennextjs/cloudflare into the browser
  // bundle (lib/log.ts is loaded from error boundaries). Instead we resolve
  // it lazily and synchronously — the import map cache makes this cheap
  // after the first call.
  void (async () => {
    try {
      const { waitUntil } = await import("@/lib/cf-context").catch(() => ({ waitUntil: (p: Promise<unknown>) => { void p.catch(() => undefined); } }));
      waitUntil(work);
    } catch {
      void work.catch(() => undefined);
    }
  })();
}

/**
 * POST the error to the consumer worker's /__sentry-forward handler so it
 * can call captureException via its active @sentry/cloudflare client.
 * Uses OpenNext's cf-context to resolve the CONSUMER binding + secret.
 * Silently drops if either is missing — the console line is still in tail.
 */
async function forwardViaConsumer(
  event: string,
  fields: LogFields,
  rawErr?: unknown,
): Promise<void> {
  // Static import of the OpenNext context helper. Safe to bundle on the
  // main worker; on test runs without Cloudflare bindings, getEnvAsync
  // rejects and we silently drop.
  const { getEnvAsync } = await import("@/lib/cf-context").catch(() => ({
    getEnvAsync: () => Promise.reject(new Error("no cf-context")),
  }));

  const env = await getEnvAsync().catch(() => null) as {
    CONSUMER?:           { fetch: (input: string, init?: unknown) => Promise<unknown> };
    JOBS_TRIGGER_SECRET?: string;
  } | null;
  if (!env?.CONSUMER || !env.JOBS_TRIGGER_SECRET) {
    // Breadcrumb so we can tell from `wrangler tail` whether the missing
    // piece is the binding or the secret.
    console.warn(`[sentry-forward] skipped: hasConsumer=${!!env?.CONSUMER} hasSecret=${!!env?.JOBS_TRIGGER_SECRET}`);
    return;
  }

  const serialisedErr = rawErr instanceof Error
    ? { name: rawErr.name, msg: rawErr.message, stack: rawErr.stack }
    : { name: "LoggedError", msg: stringifyErr(rawErr) };

  await env.CONSUMER.fetch("https://consumer/__sentry-forward", {
    method: "POST",
    headers: {
      "content-type":  "application/json",
      "x-jobs-secret": env.JOBS_TRIGGER_SECRET,
    },
    body: JSON.stringify({ event, fields, err: serialisedErr }),
  }).catch((err: unknown) => {
    console.warn(`[sentry-forward] consumer fetch failed: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/**
 * Render a non-Error thrown value into a human-readable string for Sentry's
 * `originalErr` extra. Plain `String(obj)` collapses objects to the useless
 * "[object Object]"; D1 / Queue rejections in particular are plain objects
 * that carry the real detail on `message` / `code`, so JSON-serialise them.
 */
function stringifyErr(err: unknown): string {
  if (typeof err === "string") return err;
  if (err === null || err === undefined) return String(err);
  if (typeof err !== "object") return String(err);
  try {
    const json = JSON.stringify(err);
    // Objects with no own-enumerable keys serialise to "{}" — fall back to
    // the coerced string (still better than nothing for those).
    return json && json !== "{}" ? json : String(err);
  } catch {
    return String(err);
  }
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
