/**
 * Sentry client initialization. Reuses the same DSN as the web app so
 * mobile errors land in the same project (filterable by `environment`
 * and `tags.platform`).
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

let initialized = false;

export function initSentry(): void {
  if (initialized) return;
  const dsn = (Constants.expoConfig?.extra as SentryExtra | undefined)?.sentryDsn;
  if (!dsn) return;

  Sentry.init({
    dsn,
    environment: __DEV__ ? "development" : "production",
    release:     Application.nativeApplicationVersion ?? "0.0.0",
    dist:        Application.nativeBuildVersion ?? undefined,
    tracesSampleRate: __DEV__ ? 0 : 0.1,
    // Don't send default PII; the web project has the same setting.
    sendDefaultPii: false,
    beforeSend(event) {
      event.tags = { ...event.tags, platform: Platform.OS };
      return event;
    },
  });
  initialized = true;
}

export const captureException = (err: unknown, context?: Record<string, unknown>) => {
  if (initialized) {
    Sentry.captureException(err, { extra: context });
  } else if (__DEV__) {
    console.error("[mobile/error]", err, context);
  }
};
