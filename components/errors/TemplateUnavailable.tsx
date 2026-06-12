import Link from "next/link";

/**
 * Custom-method template missing (Gap 7): the client's resolved method is
 * `custom` but the coach's template (or the client's snapshot) isn't
 * available — deleted, deactivated, or never published. The client can't fix
 * this themselves, so the only action is contacting the coach. CALLERS log
 * this to Sentry (coach_id + client_id) — it's a data/coach-config issue.
 */
const COPY = {
  onboarding: {
    headline: "Your setup isn't ready yet",
    body:     "Your coach's budget template isn't available right now. Contact your coach to get started.",
  },
  dashboard: {
    headline: "Your budget method needs attention",
    body:     "Your coach's custom template isn't available. Contact your coach to restore your setup.",
  },
} as const;

export default function TemplateUnavailable({
  reason = "dashboard",
  fullScreen = false,
}: {
  reason?: keyof typeof COPY;
  fullScreen?: boolean;
}) {
  const copy = COPY[reason];
  const card = (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-8 text-center max-w-xl mx-auto w-full">
      <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto mb-4">
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v3.75m0 3.75h.008v.008H12v-.008ZM21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
        </svg>
      </div>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-1.5">{copy.headline}</h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-6 max-w-sm mx-auto">{copy.body}</p>
      <Link
        href="/app/coach-thread"
        className="inline-block px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity min-h-[44px]"
      >
        Message your coach
      </Link>
    </section>
  );
  if (!fullScreen) return card;
  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      {card}
    </div>
  );
}
