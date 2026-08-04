"use client";

import { useEffect } from "react";
import { logClientError } from "@/lib/log-client";
import Button from "@/components/ui/Button";
import { isStaleDeploymentError } from "@/lib/errors/stale-deployment";
import { StaleDeploymentFallback } from "@/components/errors";

export default function TransactionsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logClientError("boundary_caught", error, { module: "app.transactions.error", digest: error.digest });
  }, [error]);

  // A tab older than the running deployment can't recover via reset() —
  // its Server Action ids are gone. Offer a reload instead.
  if (isStaleDeploymentError(error)) return <StaleDeploymentFallback />;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-16 text-center">
      <p className="text-4xl mb-4">⚠️</p>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
        Couldn&apos;t Load Transactions
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
        There was a problem loading your transactions. Your data is safe — please try again.
      </p>
      <Button variant="primary" onClick={reset}>
        Try Again
      </Button>
    </div>
  );
}
