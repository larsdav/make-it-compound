"use client";

import { useEffect } from "react";
import { logClientError } from "@/lib/log-client";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { isStaleDeploymentError } from "@/lib/errors/stale-deployment";
import { StaleDeploymentFallback } from "@/components/errors";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logClientError("boundary_caught", error, { module: "app.dashboard.error", digest: error.digest });
  }, [error]);

  // A tab older than the running deployment can't recover via reset() —
  // its Server Action ids are gone. Offer a reload instead.
  if (isStaleDeploymentError(error)) return <StaleDeploymentFallback />;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8">
      <Card bordered className="p-10 text-center">
        <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-500 dark:text-rose-400 flex items-center justify-center mx-auto mb-4 text-2xl">!</div>
        <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">Something went wrong</p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-5 max-w-xs mx-auto">
          We couldn&apos;t load your dashboard. Try refreshing the page.
        </p>
        <Button variant="primary" size="sm" onClick={reset}>
          Try Again
        </Button>
      </Card>
    </div>
  );
}
