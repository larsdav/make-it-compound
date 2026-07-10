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

// Session Replay is gated to product surfaces (portal + coach + admin + auth)
// ONLY. Replay's quota (1% baseline sample + 100%-on-error) is burned per
// PAGE LOAD regardless of whether the visitor ever reaches a product screen —
// the anonymous marketing site (home/pricing/blog/resources) is by far the
// highest-traffic AND highest-bot-traffic surface, so loading the integration
// unconditionally there was spending most of the quota on sessions that were
// never going to convert. Error capture itself (Sentry.init below, minus the
// replay integration) stays global — every route still reports exceptions;
// only session Replay recording is conditional.
// Accepted limitation: a client-side (soft) navigation from marketing into
// the portal won't retroactively start Replay for that session — this check
// only runs at Sentry.init time (module eval, i.e. once per hard page load).
// That's fine in practice: the common entry into product surfaces is a hard
// load (typed URL, bookmark, post-login redirect), not a same-session SPA
// transition from a marketing page.
const isProductSurface = /^\/(app|coach|admin|auth)(\/|$)/.test(
  typeof window !== "undefined" ? window.location.pathname : "",
);

Sentry.init({
  ...sharedSentryOptions,
  integrations: isProductSurface
    ? [
        Sentry.replayIntegration({
          // Never capture form inputs — financial app, any field could be
          // an account number, SSN, or password.
          maskAllInputs: true,
          blockAllMedia: false,
        }),
      ]
    : [],
});

// Required by Next.js App Router so Sentry can instrument client-side
// navigations (router transitions). No-op when Sentry is disabled.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
