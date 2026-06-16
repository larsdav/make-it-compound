"use client";

import { useEffect } from "react";
import { logClientError } from "@/lib/log-client";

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

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8">
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-10 text-center">
        <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-500 dark:text-rose-400 flex items-center justify-center mx-auto mb-4 text-2xl">!</div>
        <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">Something went wrong</p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-5 max-w-xs mx-auto">
          We couldn&apos;t load your dashboard. Try refreshing the page.
        </p>
        <button
          onClick={reset}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
        >
          Try Again
        </button>
      </div>
    </div>
  );
}
