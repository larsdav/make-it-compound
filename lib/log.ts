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
  switch (level) {
    case "debug": (globalThis.console).debug(serialised); break;
    case "info":  (globalThis.console).info(serialised);  break;
    case "warn":  (globalThis.console).warn(serialised);  break;
    case "error": (globalThis.console).error(serialised); break;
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
  if (level === "info" || level === "warn" || level === "error") {
    forwardToSentry(level, event, merged, rawErr);
  }
}

/**
 * Forward warn/error events to Sentry.
 *
 *   • Consumer worker: an active @sentry/cloudflare client exists (set up
 *     by `withSentry` in queue-consumer.ts), so we call captureException /
 *     captureMessage directly here.
 *   • Main worker (Next.js via OpenNext): @sentry/nextjs cannot be bundled
 *     in (its @sentry/node + @opentelemetry/* transitive deps require
 *     Node-only modules that esbuild can't resolve for the Workers
 *     target), so no SDK is initialised on this worker. Instead we POST
 *     the event over the CONSUMER service binding to /__sentry-forward,
 *     which re-emits through the consumer's already-initialised client.
 *
 * Both paths are fire-and-forget via ctx.waitUntil — never block the
 * originating request on Sentry I/O. Both paths catch their own errors;
 * the structured JSON line is already on the console via emit() above so
 * the signal is never lost.
 */
function forwardToSentry(
  level: "info" | "warn" | "error",
  event: string,
  fields: LogFields,
  rawErr?: unknown,
): void {
  // Browser: no SDK, nothing to do. Client errors will land in tail via
  // console.error and (if re-enabled) in @sentry/nextjs's client bundle.
  if (typeof window !== "undefined") return;

  // `fields` is already redacted; we keep its `err` ({ name, msg }) in `rest`
  // so the Logs-tab entry still shows the error inline. `rawErr` is the
  // un-redacted original used to build the Issue (real message + stack).
  const { module: mod, ...rest } = fields as { module?: string } & LogFields;
  const tags: Record<string, string> = { evt: event };
  if (typeof mod === "string") tags.module = mod;
  // Attach the user id (if the caller supplied one) so Sentry can group and
  // filter Issues/Logs by affected user — no PII, id only.
  const userId = typeof rest.userId === "string" ? rest.userId
    : typeof rest.userId === "number" ? String(rest.userId)
    : undefined;
  const user = userId ? { id: userId } : undefined;

  const work = (async () => {
    try {
      // Path 1: consumer worker — direct capture via the active client.
      // `@sentry/cloudflare` is lightweight (only depends on @sentry/core
      // and @opentelemetry/api types) so it bundles cleanly into both
      // workers — but getClient() returns null on the main worker because
      // nothing has called withSentry there.
      //
      // IMPORTANT: use a string literal (not a variable) so esbuild can
      // statically bundle it for the consumer worker. The webpackIgnore
      // comment stops webpack from bundling it in the main worker, where
      // it will fail at runtime and fall through to forwardViaConsumer.
      const Sentry = await import(/* webpackIgnore: true */ "@sentry/cloudflare")
        .catch(() => null) as null | {
          getClient: () => unknown;
          captureException: (err: unknown, ctx?: unknown) => void;
          logger: {
            info:  (msg: string, attrs?: Record<string, unknown>) => void;
            warn:  (msg: string, attrs?: Record<string, unknown>) => void;
            error: (msg: string, attrs?: Record<string, unknown>) => void;
          };
          flush: (timeoutMs?: number) => Promise<boolean>;
        };

      if (Sentry && Sentry.getClient()) {
        const attrs: Record<string, unknown> = {
          ...rest,
          ...(typeof mod === "string" ? { module: mod } : {}),
          source_worker: "consumer",
        };
        // Real Error instances fingerprint as Issues for grouping, carrying
        // the original message + stack. For non-Error errors (strings,
        // objects) build a synthetic Error whose message is the actual thrown
        // value (not the bare event slug) so the Issue is self-describing.
        if (level === "error") {
          if (rawErr instanceof Error) {
            Sentry.captureException(rawErr, { level: "error", tags, extra: rest, user });
          } else if (rawErr !== undefined && rawErr !== null) {
            const detail = stringifyErr(rawErr);
            const synth = new Error(`${event}: ${detail}`);
            synth.name = "LoggedError";
            Sentry.captureException(synth, { level: "error", tags, extra: { ...rest, originalErr: detail }, user });
          }
        }
        switch (level) {
          case "info":  Sentry.logger.info (event, attrs); break;
          case "warn":  Sentry.logger.warn (event, attrs); break;
          case "error": Sentry.logger.error(event, attrs); break;
        }
        // DO NOT call Sentry.flush() here. In the scheduled-handler context,
        // withSentry's wrapScheduledHandler adds flushAndDispose to
        // ctx.waitUntil which correctly waits for all pending work before
        // flushing. Calling flush from a floating promise races with that
        // mechanism and can cause the client to be disposed before our
        // Sentry.logger.* events reach the transport.
        console.debug(`[sentry-forward] local capture ok: evt=${event} level=${level}`);
        return;
      } else if (Sentry) {
        // Sentry module loaded but no active client — happens if the dynamic
        // import resolved on the main worker (webpack ignored it) or before
        // withSentry has been called. Fall through to the service-binding path.
        console.debug(`[sentry-forward] no client: evt=${event} level=${level}`);
      }

      // Path 2: main worker — forward to the consumer via service binding.
      await forwardViaConsumer(level, event, fields, rawErr);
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
 * POST the event to the consumer worker's /__sentry-forward handler.
 * Uses OpenNext's cf-context to resolve the CONSUMER service binding +
 * JOBS_TRIGGER_SECRET. If either is missing, silently drop — the console
 * line above is still in tail.
 */
async function forwardViaConsumer(
  level: "info" | "warn" | "error",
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

  // Serialise the ORIGINAL error (rawErr — not the redacted copy in `fields`)
  // into the wire shape the consumer's /__sentry-forward handler expects, so
  // the receiver can rebuild an Error WITH its real message + stack for
  // fingerprinting + grouping in Sentry. A non-Error thrown value still
  // produces an Issue, titled with the stringified value rather than nothing.
  //
  // The redacted `fields` (which keeps `err: { name, msg }`) is forwarded as
  // `fields` so the consumer's Logs-tab entry shows the error inline too.
  const serialisedErr = rawErr instanceof Error
    ? { name: rawErr.name, msg: rawErr.message, stack: rawErr.stack }
    : rawErr !== undefined && rawErr !== null
      ? { name: "LoggedError", msg: stringifyErr(rawErr) }
      : undefined;

  const res = await env.CONSUMER.fetch("https://consumer/__sentry-forward", {
    method: "POST",
    headers: {
      "content-type":  "application/json",
      "x-jobs-secret": env.JOBS_TRIGGER_SECRET,
    },
    body: JSON.stringify({
      level,
      event,
      fields,
      err: serialisedErr,
    }),
  }).catch((err: unknown) => {
    console.warn(`[sentry-forward] consumer fetch failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  if (res && typeof (res as { status?: number }).status === "number") {
    console.debug(`[sentry-forward] consumer responded ${(res as { status: number }).status} (evt=${event})`);
  }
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
