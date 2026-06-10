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
  });
}
