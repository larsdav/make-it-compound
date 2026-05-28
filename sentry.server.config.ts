// Sentry config for server-side runtime (Workers/Node).
// Hardened defaults live in lib/sentry-config.ts — see comments there for
// why we override the wizard's `sendDefaultPii: true`.

import * as Sentry from "@sentry/nextjs";
import { sharedSentryOptions } from "@/lib/sentry-config";

Sentry.init({
  ...sharedSentryOptions,
  initialScope: { tags: { worker: "main" } },
});
