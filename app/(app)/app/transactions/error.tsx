"use client";

import { useEffect } from "react";
import { logger } from "@/lib/log";

const log = logger.child({ module: "app.transactions.error" });

export default function TransactionsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    log.error("boundary_caught", { err: error, digest: error.digest });
  }, [error]);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-16 text-center">
      <p className="text-4xl mb-4">⚠️</p>
      <h2 className="text-lg font-bold text-brand-black dark:text-white mb-2">
        Couldn&apos;t load transactions
      </h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
        There was a problem loading your transactions. Your data is safe — please try again.
      </p>
      <button
        onClick={reset}
        className="px-5 py-2.5 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
      >
        Try again
      </button>
    </div>
  );
}
