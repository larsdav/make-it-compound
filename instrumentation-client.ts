// Client-side (browser) Sentry bootstrap.
//
// This file is compiled into the CLIENT bundle only — it is never part of
// the OpenNext worker bundle, so the esbuild "Could not resolve 'util'"
// problem that blocks @sentry/nextjs on the server worker (see next.config.ts
// and instrumentation.ts) does not apply here.
//
// LAZY since 2026-07-15: this module no longer imports the SDK statically —
// all loading/init goes through lib/sentry-client.ts (dynamic import), which
// keeps the ~170 KB-gzip Sentry chunk out of the eager bundle on every route.
// Behavior by surface:
//
//   • Product surfaces (/app, /coach, /admin, /auth): SDK loads + inits at
//     boot exactly as before, WITH Session Replay (masked inputs). Same
//     coverage, one async chunk fetch.
//   • Marketing pages: nothing loads until the first window `error` /
//     `unhandledrejection` that is NOT already in `ignoreErrors` — critically
//     including the per-page-load Next.js 16.2.x `isAbsoluteUrl` throw (see
//     CLAUDE.md Known Issues), which would otherwise force the SDK to load on
//     every marketing view and defeat the deferral. The triggering error (and
//     any that fire while the chunk fetches) is buffered and captured after
//     init, then Sentry's own global handlers take over.
//   • Handled errors on marketing pages (lib/log-client.ts) also load + init
//     the SDK on demand — an error boundary catch still becomes an Issue.
//   • SPA navigation from a marketing page into a product surface inits the
//     SDK (with Replay) via onRouterTransitionStart below — this upgrade
//     REMOVES the previously accepted limitation that a soft navigation into
//     the portal ran without Replay for the rest of the session.
//
// Shares the hardened init options (PII scrubbing via beforeSend, tracing
// off, log-forwarding off) with the consumer worker — see lib/sentry-config.ts.
// Empty NEXT_PUBLIC_SENTRY_DSN (dev/CI) short-circuits everything here: no
// listeners, no chunk fetch, no events.

import { ensureSentryClient, getLoadedSentry, isProductSurfacePath } from "@/lib/sentry-client";
import { sharedSentryOptions } from "@/lib/sentry-config";

const sentryEnabled = typeof window !== "undefined" && sharedSentryOptions.enabled;

if (sentryEnabled) {
  if (isProductSurfacePath(window.location.pathname)) {
    void ensureSentryClient({ replay: true });
  } else {
    armDeferredErrorCapture();
  }
}

/**
 * Marketing-surface deferral: listen for unhandled errors/rejections with
 * plain window listeners (bytes: ~0), and only pull the SDK chunk when a
 * reportable one fires. Errors already covered by `ignoreErrors` are
 * pre-filtered with the same patterns Sentry's inboundFilters would apply
 * (string = substring match, regex = test — the SDK's own semantics), so
 * known noise can't trigger the download.
 */
function armDeferredErrorCapture(): void {
  const pending: unknown[] = [];
  let loading = false;
  let flushed = false;

  const isIgnored = (message: string): boolean =>
    sharedSentryOptions.ignoreErrors.some((pattern) =>
      typeof pattern === "string" ? message.includes(pattern) : pattern.test(message),
    );

  const handle = (err: unknown, fallbackMessage: string): void => {
    // Once the SDK is init'd its own global handlers own capture — stop
    // buffering so nothing is reported twice.
    if (flushed) return;
    const message =
      err instanceof Error ? `${err.name}: ${err.message}` : fallbackMessage || String(err ?? "");
    if (isIgnored(message)) return;
    if (pending.length < 20) pending.push(err ?? new Error(fallbackMessage || "Unknown error"));
    if (loading) return;
    loading = true;
    void ensureSentryClient({ replay: false }).then((Sentry) => {
      flushed = true;
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      if (!Sentry) return;
      for (const buffered of pending.splice(0)) {
        Sentry.captureException(
          buffered instanceof Error
            ? buffered
            : new Error(typeof buffered === "string" ? buffered : "Unhandled non-Error"),
        );
      }
    });
  };

  const onError = (event: ErrorEvent): void => handle(event.error, event.message);
  const onRejection = (event: PromiseRejectionEvent): void =>
    handle(event.reason, "Unhandled promise rejection");

  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
}

// Required by Next.js App Router so Sentry can instrument client-side
// navigations. With tracing disabled (tracesSampleRate 0) forwarding is a
// near no-op, but this hook is also the load trigger for soft navigations
// from marketing into a product surface (see the header comment).
export function onRouterTransitionStart(href: string, navigationType: string): void {
  if (!sentryEnabled) return;
  const Sentry = getLoadedSentry();
  if (Sentry) {
    Sentry.captureRouterTransitionStart(href, navigationType);
    return;
  }
  try {
    const pathname = new URL(href, window.location.origin).pathname;
    if (isProductSurfacePath(pathname)) void ensureSentryClient({ replay: true });
  } catch {
    // Malformed href — nothing to instrument.
  }
}
