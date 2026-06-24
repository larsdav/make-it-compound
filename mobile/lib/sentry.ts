import * as Sentry from "@sentry/react-native";

let initialized = false;

/** Idempotent Sentry init — called once from the root layout, before render. */
export function initSentry(): void {
  if (initialized) return;
  initialized = true;
  Sentry.init({
    dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
    environment: process.env.EXPO_PUBLIC_ENV ?? "development",
    tracesSampleRate: 0.1,
    enabled: process.env.EXPO_PUBLIC_ENV === "production",
    // PII rule mirrors the server: no emails/names/merchants in events.
    sendDefaultPii: false,
    // Drop transient network noise before it counts against the event quota.
    // A backend incident or an offline burst otherwise produces one event per
    // failed request per device × TanStack Query retries — thousands of
    // identical Issues. Server 5xx are excluded at the call site (lib/api.ts);
    // these catch the lower-level fetch/abort failures.
    ignoreErrors: [
      /Network request failed/i,
      /Failed to fetch/i,
      "AbortError",
      "TypeError: Network request failed",
    ],
    // Defense-in-depth PII scrubber (server parity) — strip user email/ip in
    // case an ad-hoc captureException attaches one.
    beforeSend(event) {
      if (event.user) {
        event.user.email = undefined;
        event.user.ip_address = undefined;
      }
      return event;
    },
  });
}
