"use client";

import { useEffect } from "react";
import { logClientError } from "@/lib/log-client";
import Button from "@/components/ui/Button";
import { isStaleDeploymentError } from "@/lib/errors/stale-deployment";
import { StaleDeploymentFallback } from "@/components/errors";

export default function CoachError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logClientError("boundary_caught", error, { module: "coach.error", digest: error.digest });
  }, [error]);

  // A tab older than the running deployment can't recover via reset() —
  // its Server Action ids are gone. Offer a reload instead.
  if (isStaleDeploymentError(error)) return <StaleDeploymentFallback />;

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-8">
      <div className="text-center max-w-sm">
        <div className="text-4xl mb-4">⚠️</div>
        <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">Something Went Wrong</h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
          An unexpected error occurred. Please try again.
        </p>
        <Button variant="primary" onClick={reset}>
          Try Again
        </Button>
      </div>
    </div>
  );
}
