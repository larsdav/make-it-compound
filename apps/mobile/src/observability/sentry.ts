/**
 * Sentry client initialization. Reuses the same DSN as the web app so
 * mobile errors land in the same project (filterable by `environment`
 * and `tags.platform`).
 *
 * Hardening to match lib/sentry-config.ts on the web:
 *   - PII scrubber: strip request bodies / cookies / sensitive headers;
 *     hash emails to domain-only; redact known token-shaped strings.
 *   - Unique release id: `${version}+${buildNumber}` so two binaries with
 *     the same version don't share a release in Sentry (breaks source-map
 *     resolution).
 *   - Navigation integration: every expo-router push leaves a breadcrumb
 *     so an error report shows the path the user took.
 *
 * Initialization is lazy + best-effort: if the DSN isn't configured
 * (dev builds without secrets), Sentry is a no-op and the rest of the
 * app keeps working.
 */

import Constants from "expo-constants";
import * as Application from "expo-application";
import * as Sentry from "@sentry/react-native";
import { Platform } from "react-native";

interface SentryExtra {
  sentryDsn?: string;
}

const SENSITIVE_KEY = /(?:password|token|secret|api[_-]?key|cookie|authorization|encrypt|plaid|stripe_secret|stripe_key|webhook_secret)/i;

function scrubValue(v: unknown): unknown {
  if (typeof v === "string") {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      // Email → domain-only ("a@b.com" → "***@b.com")
      return `***@${v.split("@")[1]}`;
    }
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

/**
 * Navigation instrumentation — wired below via Sentry.reactNavigationIntegration.
 * Exposing it lets the root layout call `routingInstrumentation.registerNavigationContainer`
 * if/when we switch to react-navigation directly. For expo-router the
 * default reactNavigationIntegration sets up route tracking automatically
 * once Sentry.wrap() is used on the root export.
 */
export const navigationIntegration = Sentry.reactNavigationIntegration({
  enableTimeToInitialDisplay: true,
});

let initialized = false;

export function initSentry(): void {
  if (initialized) return;
  const dsn = (Constants.expoConfig?.extra as SentryExtra | undefined)?.sentryDsn;
  if (!dsn) return;

  // Unique release id — distinct binaries with the same `version` field
  // get different release entries so source maps map cleanly.
  const version  = Application.nativeApplicationVersion ?? "0.0.0";
  const build    = Application.nativeBuildVersion ?? "0";
  const release  = `compound-mobile@${version}+${build}`;

  Sentry.init({
    dsn,
    environment:      __DEV__ ? "development" : "production",
    release,
    dist:             build,
    tracesSampleRate: __DEV__ ? 0 : 0.1,
    sendDefaultPii:   false,
    integrations:     [navigationIntegration],
    beforeSend(event) {
      event.tags = { ...event.tags, platform: Platform.OS };

      // Drop request body entirely — never want transaction data, form
      // posts, or auth payloads sent to a third-party error tracker.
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

      // Strip user email if it slipped through (sendDefaultPii=false
      // should prevent this, but defense in depth).
      if (event.user) {
        event.user.email = undefined;
        event.user.ip_address = undefined;
      }

      // Recursively scrub `extra` and `contexts`.
      if (event.extra)    event.extra    = scrubObject(event.extra);
      if (event.contexts) event.contexts = scrubObject(event.contexts) as typeof event.contexts;

      return event;
    },
    beforeBreadcrumb(breadcrumb) {
      // Scrub breadcrumb data too — fetch breadcrumbs auto-capture
      // request URLs which can contain query-string tokens.
      if (breadcrumb.data) {
        breadcrumb.data = scrubObject(breadcrumb.data);
      }
      return breadcrumb;
    },
  });
  initialized = true;
}

export const captureException = (err: unknown, context?: Record<string, unknown>) => {
  if (initialized) {
    Sentry.captureException(err, { extra: context });
  } else if (__DEV__) {
    // eslint-disable-next-line no-console
    console.error("[mobile/error]", err, context);
  }
};

/**
 * Wrap the root component export with this so Sentry's React error
 * boundary + navigation instrumentation activate. Usage:
 *   export default wrapWithSentry(RootLayout);
 */
export const wrapWithSentry = Sentry.wrap;
