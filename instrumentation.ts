/**
 * Next.js instrumentation hook.
 *
 *   register()        — loads runtime-specific Sentry config. Currently
 *                       both files are no-ops because the main worker
 *                       runs on Cloudflare Workers via OpenNext, where
 *                       @sentry/nextjs cannot be bundled — see the
 *                       comment block in sentry.server.config.ts.
 *
 *   onRequestError    — fires on every server-side error caught by Next's
 *                       runtime (server components, server actions, route
 *                       handlers). We log structured JSON to Workers Logs
 *                       for `wrangler tail` + Cloudflare retention. No
 *                       Sentry forward from here today (re-add when the
 *                       main worker gets withSentry wrapping).
 *
 * The consumer worker has full Sentry coverage via @sentry/cloudflare's
 * withSentry() in src/workers/queue-consumer.ts.
 */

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

  // Structured log line — Workers tail is the monitoring path on the main
  // worker. Use plain console.error here (not lib/log.ts) to avoid pulling
  // the logger module into the early-boot instrumentation path.
  console.error(
    JSON.stringify({
      lvl:        "error",
      evt:        "next.onRequestError",
      ts:         new Date().toISOString(),
      path:       request.path,
      method:     request.method,
      routePath:  context.routePath,
      routeType:  context.routeType,
      routerKind: context.routerKind,
      message,
      stack: stack?.split("\n").slice(0, 8).join("\n"),
    }),
  );
};
