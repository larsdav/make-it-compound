// Sentry config for edge features (middleware, edge routes).
// Hardened defaults live in lib/sentry-config.ts.

import * as Sentry from "@sentry/nextjs";
import { sharedSentryOptions } from "@/lib/sentry-config";

Sentry.init({
  ...sharedSentryOptions,
  initialScope: { tags: { worker: "main" } },
});
