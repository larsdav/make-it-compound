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

export function register(): void {
  // No-op. Sentry init lives on the consumer worker (withSentry around
  // queue-consumer.ts), and main-worker emissions are forwarded over the
  // CONSUMER service binding.
}

export const onRequestError: NonNullable<
  typeof import("next/server").NextResponse extends never ? never : ((err: unknown, request: { path: string; method: string }, context: { routerKind: string; routePath: string; routeType: string }) => void | Promise<void>)
> = (err, request, context) => {
  log.error("next.onRequestError", {
    err,
    path:       request.path,
    method:     request.method,
    routePath:  context.routePath,
    routeType:  context.routeType,
    routerKind: context.routerKind,
  });
};
