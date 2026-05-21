/**
 * Next.js instrumentation hook.
 *
 *   register()        — loads the right Sentry config per runtime
 *                       (server vs edge). @sentry/nextjs ships separate
 *                       configs because their bundles diverge.
 *
 *   onRequestError    — fires on every server-side error caught by Next's
 *                       runtime (server components, server actions, route
 *                       handlers). We:
 *                         1. log structured JSON to Workers Logs (for
 *                            `wrangler tail` + Cloudflare retention)
 *                         2. forward to Sentry via `captureRequestError`
 *                            so errors aggregate + alerting fires
 *
 * PII scrubbing happens inside @sentry/nextjs's beforeSend hook (see
 * lib/sentry-config.ts). Request bodies, cookies, sensitive headers
 * are stripped before any event leaves the worker.
 */

import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError: NonNullable<
  typeof import("next/server").NextResponse extends never ? never : ((err: unknown, request: { path: string; method: string }, context: { routerKind: string; routePath: string; routeType: string }) => void | Promise<void>)
> = (err, request, context) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack   = err instanceof Error ? err.stack   : undefined;

  // Keep the structured log line — Workers Logs is the operational
  // monitoring path even when Sentry is also configured.
  console.error(
    "[next.onRequestError]",
    JSON.stringify({
      path:       request.path,
      method:     request.method,
      routePath:  context.routePath,
      routeType:  context.routeType,
      routerKind: context.routerKind,
      message,
      stack: stack?.split("\n").slice(0, 8).join("\n"),
    }),
  );

  // Forward to Sentry via the official hook. captureRequestError handles
  // the runtime-aware dispatch (server vs edge) internally. Next's
  // onRequestError gives us `{ path, method }` only; Sentry's RequestInfo
  // type wants `headers` too, so we pass an empty record — beforeSend in
  // lib/sentry-config.ts is the PII boundary anyway.
  Sentry.captureRequestError(err, { ...request, headers: {} }, context);
};
