/**
 * Shared Sentry init options used by all three runtime entry points
 * (sentry.server.config.ts, sentry.edge.config.ts, instrumentation-client.ts).
 *
 * Hardening over the Sentry wizard defaults:
 *
 *   • sendDefaultPii = false — financial app, never auto-send IP / cookies /
 *     headers / bodies. PII leakage to a third party = SOC2 + GDPR violation.
 *     We attach `user.id` explicitly in the few places we want it.
 *
 *   • tracesSampleRate = 0.1 — capture 10% of transactions, not 100%.
 *     Sentry free tier is 10k transactions/mo; at the user's traffic level
 *     100% would hit the cap in days. Errors are still captured at 100%.
 *
 *   • beforeSend — defense-in-depth scrubber. Strips any field whose key
 *     matches /token|secret|password|cookie|encrypt|plaid|stripe_secret/
 *     and hashes email addresses to domain-only.
 *
 *   • Empty DSN = no-op. Lets CI / dev run without sending events.
 */

import type { ErrorEvent, EventHint } from "@sentry/nextjs";

const SENSITIVE_KEY = /(?:password|token|secret|api[_-]?key|cookie|authorization|encrypt|plaid|stripe_secret|stripe_key|webhook_secret)/i;

function scrubValue(v: unknown): unknown {
  if (typeof v === "string") {
    // Email → domain-only ("a@b.com" → "***@b.com")
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      return `***@${v.split("@")[1]}`;
    }
    // Token / key shapes
    if (/^(?:eyJ|sk_|pk_|whsec_|access-|public-|bearer )/i.test(v)) {
      return "[REDACTED]";
    }
    return v;
  }
  if (Array.isArray(v)) return v.map(scrubValue);
  if (v && typeof v === "object") return scrubObject(v as Record<string, unknown>);
  return v;
}

function scrubObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEY.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = scrubValue(v);
    }
  }
  return out;
}

export function beforeSend(event: ErrorEvent, _hint: EventHint): ErrorEvent | null {
  // Drop request body entirely — never want transaction data, form posts,
  // or auth payloads sent to a third-party error tracker.
  if (event.request) {
    event.request.data = undefined;
    event.request.cookies = undefined;
    if (event.request.headers) {
      const cleanHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(event.request.headers)) {
        if (!SENSITIVE_KEY.test(k)) cleanHeaders[k] = typeof v === "string" ? v : String(v);
      }
      event.request.headers = cleanHeaders;
    }
  }

  // Strip user email if it slipped through (sendDefaultPii=false should
  // prevent this, but defense in depth).
  if (event.user) {
    event.user.email = undefined;
    event.user.ip_address = undefined;
  }

  // Recursively scrub `extra` and `contexts`.
  if (event.extra)    event.extra    = scrubObject(event.extra);
  if (event.contexts) event.contexts = scrubObject(event.contexts) as typeof event.contexts;

  return event;
}

export const sharedSentryOptions = {
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN ?? "",
  // BUILD-time inlined (NEXT_PUBLIC_*): must be in the committed
  // .env.build.{prod,dev} files, not just wrangler.jsonc — the runtime var
  // can't reach the client bundle or this module's init-time evaluation, so
  // dev events were tagged "production" until 2026-07-13 (the fallback below
  // baked in). Guarded by __tests__/build-env.test.ts.
  environment: process.env.NEXT_PUBLIC_ENVIRONMENT ?? "production",

  // Drop known-noise errors before they count against the event quota.
  // `isAbsoluteUrl is not a function` is a documented Next.js 16.2.x browser
  // bundle bug (a CJS lazy-getter init race vs the first <Link> render — see
  // CLAUDE.md Known Issues). It can fire on EVERY page load in the browser, so
  // left unfiltered it's a per-pageview event flood and a guaranteed overage as
  // traffic scales — one Issue group, but billed per event. Server-side the
  // export resolves fine, so this only matters for the client bundle. The rest
  // are third-party/extension/network noise the app can't act on.
  // The pattern tolerates the CJS-interop call shape — the browser message is
  // "(0 , _utils.isAbsoluteUrl) is not a function", paren included, so a bare
  // /isAbsoluteUrl is not a function/ would never match it. Also load-bearing
  // for the marketing lazy-load gate (instrumentation-client.ts pre-filters
  // with these same patterns before fetching the SDK chunk).
  ignoreErrors: [
    /isAbsoluteUrl\)? is not a function/,
    // Browser extension + injected-script noise.
    /ResizeObserver loop (?:limit exceeded|completed with undelivered notifications)/,
    "Non-Error promise rejection captured",
    // Transient network errors from fetch in the browser — not actionable.
    /Failed to fetch/,
    /NetworkError when attempting to fetch resource/,
    /Load failed/,
  ],

  // Errors are captured at 100% by default (sampling applies to traces).
  // We disable tracing entirely: every traced request on Workers wraps in
  // spans + ships a transaction event, which is real CPU + bandwidth cost.
  // Cloudflare's built-in Workers dashboard already shows p99 timings;
  // turn this back on when you need user-level APM.
  tracesSampleRate: 0,

  // Session Replay — browser only (ignored by server/consumer/mobile).
  // Captures 100% of sessions where an error fires so you can see exactly
  // what the user was doing. 1% of clean sessions for baseline UX review.
  // NOTE (2026-07-10): the replay INTEGRATION only mounts on portal routes
  // (/app, /coach, /admin, /auth — see lib/sentry-client.ts, the lazy
  // loader that owns browser init since 2026-07-15), so these rates never
  // spend replay quota on anonymous marketing traffic.
  replaysOnErrorSampleRate: 1.0,
  replaysSessionSampleRate: 0.01,

  // Disable Sentry's log forwarding. We already capture every console.*
  // call via Cloudflare Workers Logs at 100% sampling (see wrangler.jsonc
  // observability block). Forwarding to Sentry too means one HTTPS POST
  // per log line — brutal on Workers, and the data is redundant.
  enableLogs: false,

  // CRITICAL: never send PII for a financial app — see beforeSend below.
  sendDefaultPii: false,
  beforeSend,

  // Don't send events in dev / CI — DSN absence already disables, but
  // making the intent explicit avoids accidental events from local runs.
  enabled: (process.env.NEXT_PUBLIC_SENTRY_DSN ?? "").length > 0,
};
