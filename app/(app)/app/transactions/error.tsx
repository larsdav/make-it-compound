"use client";

import { useEffect } from "react";
import { logClientError } from "@/lib/log-client";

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

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-16 text-center">
      <p className="text-4xl mb-4">⚠️</p>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
        Couldn&apos;t Load Transactions
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6">
        There was a problem loading your transactions. Your data is safe — please try again.
      </p>
      <button
        onClick={reset}
        className="px-5 py-2.5 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
      >
        Try Again
      </button>
    </div>
  );
}
