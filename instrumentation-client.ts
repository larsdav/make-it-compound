// Client-side (browser) Sentry init.
//
// This file is compiled into the CLIENT bundle only — it is never part of
// the OpenNext worker bundle, so the esbuild "Could not resolve 'util'"
// problem that blocks @sentry/nextjs on the server worker (see next.config.ts
// and instrumentation.ts) does not apply here. @sentry/nextjs's browser entry
// is browser-safe.
//
// Shares the hardened init options (PII scrubbing via beforeSend, tracing off,
// log-forwarding off) with the consumer worker — see lib/sentry-config.ts.
// Empty NEXT_PUBLIC_SENTRY_DSN makes init a no-op (`enabled: false`), so CI and
// dev stay silent. Browser errors still also surface via app/global-error.tsx
// and the per-segment error.tsx boundaries.

import * as Sentry from "@sentry/nextjs";
import { sharedSentryOptions } from "@/lib/sentry-config";

Sentry.init({
  ...sharedSentryOptions,
  integrations: [
    Sentry.replayIntegration({
      // Never capture form inputs — financial app, any field could be
      // an account number, SSN, or password.
      maskAllInputs: true,
      blockAllMedia: false,
    }),
  ],
});

// Required by Next.js App Router so Sentry can instrument client-side
// navigations (router transitions). No-op when Sentry is disabled.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
