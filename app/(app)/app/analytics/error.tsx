"use client";

import { useEffect } from "react";
import { logClientError } from "@/lib/log-client";
import Button from "@/components/ui/Button";

export default function AnalyticsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    logClientError("boundary_caught", error, { module: "app.analytics.error", digest: error.digest });
  }, [error]);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-16 text-center">
      <p className="text-4xl mb-4">⚠️</p>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
        Couldn&apos;t Load Analytics
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
        There was a problem loading your analytics. Your data is safe — please try again.
      </p>
      <Button variant="primary" onClick={reset}>
        Try Again
      </Button>
    </div>
  );
}
