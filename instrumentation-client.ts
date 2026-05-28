// Client-side Sentry init — intentionally a no-op for now.
//
// Bringing @sentry/nextjs into the build pulled @sentry/node and
// @opentelemetry/* into OpenNext's worker bundle (esbuild "Could not
// resolve 'util'", etc.) — see sentry.server.config.ts. Until the main
// worker is wrapped with @sentry/cloudflare's withSentry at the worker
// entry, we keep the build clean by skipping client init too.
//
// Browser-side error visibility comes from app/global-error.tsx and the
// per-segment error.tsx boundaries (rendered with the error digest).

export const onRouterTransitionStart = (() => undefined) as unknown as
  (...args: never[]) => void;
