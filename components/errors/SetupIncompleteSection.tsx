import Link from "next/link";

/**
 * In-dashboard partial state (Gap 7): a method section whose backing data is
 * missing — either the setup never finished (expected; `reason="incomplete"`)
 * or the setup row says complete but its method tables are empty
 * (data-integrity issue — the CALLER logs that to Sentry; this component
 * stays purely presentational and never blames the user either way).
 */
export default function SetupIncompleteSection({
  reason = "incomplete",
  continueHref,
}: {
  /** `incomplete` — resume onboarding; `missing_data` — completed setup with
   *  no data behind it (copy avoids "continue where you left off"). */
  reason?: "incomplete" | "missing_data";
  /** Onboarding path to resume; omit to hide the CTA (partner views). */
  continueHref?: string;
}) {
  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
        Finish your setup to see this
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
        {reason === "missing_data"
          ? "Your budget categories haven't been set up yet, so there's nothing to show here. A quick pass through setup fixes it."
          : "This section fills in once your budget setup is complete."}
      </p>
      {continueHref && (
        <Link
          href={continueHref}
          className="inline-block mt-4 px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity min-h-[40px]"
        >
          Continue setup
        </Link>
      )}
    </section>
  );
}
