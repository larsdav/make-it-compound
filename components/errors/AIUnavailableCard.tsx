"use client";

/**
 * AI generation failed (Gap 7). Two variants:
 *
 *   `quiet` — consumer dashboard summary slots. A small gray card with no
 *   CTA and deliberately no explanation (it's temporary; the next page load
 *   retries automatically). Never an empty/blank section.
 *
 *   `retry` — coach surfaces (session prep). Headline + one-line body +
 *   a [Try again] button that re-runs the call in place via `onRetry`.
 *
 * Never shows error codes, provider names, or stack details.
 */
export default function AIUnavailableCard({
  variant = "quiet",
  onRetry,
  retrying = false,
}: {
  variant?: "quiet" | "retry";
  /** Required for the `retry` variant. */
  onRetry?: () => void;
  retrying?: boolean;
}) {
  if (variant === "quiet") {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 dark:border-white/5 bg-transparent p-5 sm:p-6 h-full min-h-[200px] flex items-center justify-center text-center">
        <p className="text-xs text-gray-500 dark:text-ink-50/65">Summary unavailable right now.</p>
      </div>
    );
  }
  return (
    <div className="text-center py-10">
      <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">Unable to generate prep</p>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4">
        Something went wrong generating the session summary. Try again in a moment.
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="px-4 py-2 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:opacity-90 disabled:opacity-50 min-h-[40px]"
        >
          {retrying ? "Trying again…" : "Try again"}
        </button>
      )}
    </div>
  );
}
