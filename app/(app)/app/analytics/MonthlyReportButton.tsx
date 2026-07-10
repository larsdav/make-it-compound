import Link from "next/link";

/**
 * Header action on /app/analytics pointing at the canonical monthly reports.
 *
 * Historically this generated a PDF client-side with jsPDF (~500 KB of
 * client bundle, hardcoded non-brand RGB). The cron-generated report at
 * /app/reports is the single source of truth for monthly summaries now
 * (server-rendered PDF included), so this is just a link — the jsPDF code
 * path was deleted (2026-07-10 UI audit, finding: three redundant
 * monthly-report paths).
 */
export default function MonthlyReportButton() {
  return (
    <Link
      href="/app/reports"
      className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-ink-750 border border-stone-200 dark:border-white/5 rounded-xl text-sm font-semibold text-brand-black dark:text-ink-50 hover:border-brand-green hover:text-brand-green transition-colors"
    >
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
      Monthly reports
    </Link>
  );
}
