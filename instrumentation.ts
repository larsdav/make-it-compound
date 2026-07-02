/**
 * Next.js instrumentation hook.
 *
 * Sentry on the main worker is wired through lib/log.ts, which forwards
 * warn/error events to the consumer worker over the CONSUMER service
 * binding. The consumer worker is wrapped with @sentry/cloudflare's
 * withSentry, so events tagged `source_worker: "main"` show up alongside
 * consumer-emitted events in the same Sentry project.
 *
 * Why not init Sentry directly on the main worker:
 *   - @sentry/nextjs (the config-file-init SDK) ships @sentry/node +
 *     @opentelemetry/* transitively; both require Node-only modules that
 *     esbuild can't resolve when OpenNext bundles for Workers.
 *   - @sentry/cloudflare uses a withSentry() wrapper around the worker's
 *     default export, but OpenNext owns that export. The forwarding path
 *     gives us the same effective capture coverage without owning the
 *     worker entry.
 *
 * onRequestError fires on every server-side error caught by Next's
 * runtime (server components, server actions, route handlers). We route
 * it through logger.error → forwardToSentry → consumer's /__sentry-
 * forward → Sentry.captureException. The structured JSON line is also
 * emitted to Workers tail for in-context log search.
 */

import { logger } from "@/lib/log";

const log = logger.child({ module: "next.instrumentation" });

export async function register(): Promise<void> {
  // Fail closed at startup if a required server secret (DATA_ENCRYPTION_KEY,
  // Supabase keys, RESEND_API_KEY) is missing or malformed in production.
  // Previously env validation was advisory — only surfaced via /api/health —
  // so a worker could boot and run with, e.g., no encryption key (which makes
  // lib/encryption silently persist plaintext). assertEnv() throws on the
  // required schema only; every optional/feature var stays lenient.
  //
  // Guarded to the Node runtime: the edge (middleware) runtime isn't bound to
  // server-only secrets like SUPABASE_SERVICE_ROLE_KEY, so asserting there
  // would throw a false positive and take down middleware.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production") {
    try {
      const { assertEnv } = await import("@/lib/env");
      assertEnv();
    } catch (err) {
      log.error("env_validation_failed_at_startup", { err });
      throw err;
    }
  }

  // Sentry init lives on the consumer worker (withSentry around
  // queue-consumer.ts), and main-worker emissions are forwarded over the
  // CONSUMER service binding — nothing to initialize here.
}

export const onRequestError: NonNullable<
  typeof import("next/server").NextResponse extends never ? never : ((err: unknown, request: { path: string; method: string }, context: { routerKind: string; routePath: string; routeType: string }) => void | Promise<void>)
> = (err, request, context) => {
  // In production, Next.js replaces the real Server Components error with a
  // generic masked message ("...omitted in production builds...") before it
  // reaches this hook — `err.digest` is the only surviving pointer back to
  // the original error. redact() in lib/log.ts collapses any Error to just
  // { name, msg }, which would drop it, so pull it out as its own field.
  const digest = typeof err === "object" && err !== null && "digest" in err
    ? (err as { digest?: unknown }).digest
    : undefined;

  log.error("next.onRequestError", {
    err,
    digest:     typeof digest === "string" ? digest : undefined,
    path:       request.path,
    method:     request.method,
    routePath:  context.routePath,
    routeType:  context.routeType,
    routerKind: context.routerKind,
  });
};
