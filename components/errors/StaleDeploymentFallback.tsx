"use client";

/**
 * Error-boundary fallback for the deploy-skew case
 * (see lib/errors/stale-deployment.ts for the mechanism).
 *
 * A Server Action call that fails because the tab predates the current
 * deployment escapes to the nearest boundary whenever the call site has no
 * `catch` of its own. Those boundaries all offer "Try Again" (`reset()`),
 * which re-runs the same dead action id and fails identically — so skew gets
 * this fallback instead, and the only button reloads.
 *
 * Presentational, per the components/errors rules: no stack trace, no code
 * slug, one clear next action.
 */

import Button from "@/components/ui/Button";
import { GENERIC_ERRORS } from "@/lib/errors/messages";

export default function StaleDeploymentFallback() {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-8">
      <div className="text-center max-w-sm">
        <div className="text-4xl mb-4">🔄</div>
        <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
          This Page Is Out of Date
        </h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
          {GENERIC_ERRORS.staleDeployment}
        </p>
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    </div>
  );
}
