/**
 * Client-side error logging.
 *
 * Why this exists: the server logger (lib/log.ts) early-returns its Sentry
 * forward when `typeof window !== "undefined"`, so calling `logger.error` from
 * a "use client" component only reaches `console.error` — it never becomes a
 * Sentry Issue. And Sentry's browser SDK only auto-captures UNHANDLED errors +
 * React error-boundary throws; anything we catch in a `try/catch` is invisible
 * to it. That's exactly the gap behind every graceful `catch` that shows the
 * user a toast but leaves us blind when they report "it didn't work".
 *
 * `logClientError` closes that: it captures the error as a Sentry Issue
 * (tagged with the call-site `event` + optional `module`) AND mirrors a
 * console.error line so it's still visible in devtools / when Sentry is
 * disabled (dev/CI: empty DSN → init no-op). PII scrubbing is inherited from
 * the shared `beforeSend` in lib/sentry-config.ts, so `extra` fields are
 * scrubbed the same way server logs are.
 *
 * Usage (mirror the server `log.error("evt", { err })` shape):
 *   import { logClientError } from "@/lib/log-client";
 *   catch (e) {
 *     logClientError("budget.cover_failed", e, { module: "budget.cover" });
 *     toast.error("Couldn't reach the server…");
 *   }
 *
 * Keep `event` a stable, greppable slug ("<area>.<what>_failed") so Issues
 * group cleanly — it becomes the Sentry tag + the console event name.
 */

import type { LogFields } from "@/lib/log";
import { ensureSentryClient } from "@/lib/sentry-client";

/**
 * Capture a handled client-side error.
 *
 * @param event  Stable slug, e.g. "transactions.split_failed". Used as the
 *               Sentry `evt` tag and the console event name.
 * @param err    The caught value (Error or otherwise).
 * @param fields Optional structured context. A `module` key is promoted to a
 *               Sentry tag; everything else rides along as scrubbed `extra`.
 *               Do NOT put secrets/tokens here — but `beforeSend` scrubs
 *               common shapes as defense-in-depth regardless.
 */
export function logClientError(event: string, err: unknown, fields?: LogFields): void {
  // Always emit a console line first — survives even if the Sentry import
  // fails, and is the dev/CI surface when the DSN is empty.
  try {
    console.error(JSON.stringify({ lvl: "error", evt: event, ...(fields ?? {}), err: serialiseErr(err) }));
  } catch {
    // never let logging throw
  }

  // Forward to Sentry as an Issue. Routes through the shared lazy loader
  // (lib/sentry-client.ts) so this module stays cheap to import from hot
  // paths, never drags the SDK into an eager bundle, AND is guaranteed an
  // init'd SDK — since the 2026-07-15 lazy-init change, marketing pages don't
  // init at boot, so a raw import here would captureException into a dead
  // client and silently drop the event. Best-effort: if the SDK can't load or
  // init was a no-op (empty DSN), captureException simply does nothing.
  void (async () => {
    try {
      const Sentry = await ensureSentryClient();
      if (!Sentry || typeof Sentry.captureException !== "function") return;

      const { module: mod, ...rest } = (fields ?? {}) as { module?: unknown } & LogFields;
      const tags: Record<string, string> = { evt: event };
      if (typeof mod === "string") tags.module = mod;

      if (err instanceof Error) {
        Sentry.captureException(err, { level: "error", tags, extra: rest });
      } else {
        // Synthesise an Error so Sentry gets a title + stack; keep the
        // original rendered into `extra` for context.
        const synth = new Error(`${event}: ${serialiseErr(err)}`);
        synth.name = "LoggedClientError";
        Sentry.captureException(synth, { level: "error", tags, extra: { ...rest, originalErr: serialiseErr(err) } });
      }
    } catch {
      // Never let logging itself throw or reject visibly.
    }
  })();
}

/** Render any thrown value to a short string for the console line / Sentry extra. */
function serialiseErr(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  if (typeof err === "string") return err;
  if (err === null || err === undefined) return String(err);
  try {
    const json = JSON.stringify(err);
    return json && json !== "{}" ? json : String(err);
  } catch {
    return String(err);
  }
}
