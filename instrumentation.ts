/**
 * Next.js instrumentation hook.
 *
 * onRequestError fires on every server-side error caught by Next's runtime
 * (server components, server actions, route handlers). Logging here surfaces
 * the error to Cloudflare Workers Logs / `wrangler tail`, which OTHERWISE
 * sees only `outcome=ok, status=500` with no detail.
 *
 * Keep this minimal — too much output here will burn through log volume.
 * Stack is logged once; downstream wiring (Sentry, etc.) can hook the same
 * spot if added later.
 */

export async function register() {
  // No-op for now. The OpenNext dev init lives in next.config.ts because
  // the bundler that loads instrumentation.ts can't execute the dynamic
  // imports OpenNext does internally.
}

export const onRequestError: NonNullable<
  typeof import("next/server").NextResponse extends never ? never : ((err: unknown, request: { path: string; method: string }, context: { routerKind: string; routePath: string; routeType: string }) => void | Promise<void>)
> = (err, request, context) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack   = err instanceof Error ? err.stack   : undefined;
  console.error(
    "[next.onRequestError]",
    JSON.stringify({
      path:      request.path,
      method:    request.method,
      routePath: context.routePath,
      routeType: context.routeType,
      routerKind: context.routerKind,
      message,
      stack: stack?.split("\n").slice(0, 8).join("\n"),
    }),
  );
};
