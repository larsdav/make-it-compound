import Link from "next/link";

/**
 * METHOD_NOT_SET (Gap 7) — shown when a surface needs a resolved budget
 * method and the user has none. Expected for new users (never logged to
 * Sentry); the only action is starting setup. The dashboard normally
 * REDIRECTS to onboarding instead (lib/budget-methods/migration.ts guard) —
 * this component is for surfaces where a redirect would be hostile (e.g.
 * settings, deep links into method-specific pages).
 */
export default function MethodNotSetError({
  reason = "no_method",
}: {
  /** `no_method` — never set up; `partner_view` — household partner whose
   *  owner hasn't finished setup (no CTA: only the owner can act). */
  reason?: "no_method" | "partner_view";
}) {
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-8 text-center max-w-xl mx-auto">
      <div className="w-12 h-12 rounded-2xl bg-brand-green/10 text-brand-green dark:text-emerald-400 flex items-center justify-center mx-auto mb-4">
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 4.5v15m7.5-7.5h-15" />
        </svg>
      </div>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-1.5">
        Let&apos;s set up your budget
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-6 max-w-sm mx-auto">
        {reason === "partner_view"
          ? "Your household's budget hasn't been set up yet. It'll appear here once the budget owner finishes setting it up."
          : "You haven't chosen a budget method yet. It only takes a few minutes."}
      </p>
      {reason === "no_method" && (
        <Link
          href="/app/onboarding/method"
          className="inline-block px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity min-h-[44px]"
        >
          Set up my budget
        </Link>
      )}
    </div>
  );
}
