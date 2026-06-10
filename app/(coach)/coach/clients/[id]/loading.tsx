/**
 * Segment skeleton for /coach/clients/[id] — mirrors the page's two-column
 * layout (snapshot/brief main column + sticky panels aside) so navigating
 * between two clients shows a client-page-shaped placeholder instead of the
 * generic group-level dashboard skeleton in app/(coach)/loading.tsx.
 */
export default function CoachClientLoading() {
  return (
    <div
      className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">Loading…</span>

      {/* Main column — session brief card + client snapshot */}
      <div className="min-w-0">
        {/* Session brief card */}
        <div className="bg-white dark:bg-gray-900 rounded-2xl p-6 shadow-sm mb-6 animate-pulse">
          <div className="h-3 w-24 bg-stone-200 dark:bg-gray-800 rounded mb-3" />
          <div className="h-4 w-full bg-stone-200 dark:bg-gray-800 rounded mb-2" />
          <div className="h-4 w-3/4 bg-stone-200 dark:bg-gray-800 rounded" />
        </div>

        {/* Back link + client name header */}
        <div className="mb-6 animate-pulse">
          <div className="h-3 w-20 bg-stone-200 dark:bg-gray-800 rounded mb-2" />
          <div className="h-7 w-56 bg-stone-200 dark:bg-gray-800 rounded" />
        </div>

        {/* Snapshot stat cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-6">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm animate-pulse">
              <div className="h-3 w-20 bg-stone-200 dark:bg-gray-800 rounded mb-3" />
              <div className="h-7 w-16 bg-stone-200 dark:bg-gray-800 rounded" />
            </div>
          ))}
        </div>

        {/* Snapshot detail card */}
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
          <div className="px-6 py-3 border-b border-stone-100 dark:border-gray-800">
            <div className="h-3 w-32 bg-stone-200 dark:bg-gray-800 rounded animate-pulse" />
          </div>
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="px-6 py-4 border-t border-stone-100 dark:border-gray-800 flex items-center gap-4 animate-pulse"
            >
              <div className="h-4 flex-1 bg-stone-200 dark:bg-gray-800 rounded" />
              <div className="h-4 w-24 bg-stone-200 dark:bg-gray-800 rounded" />
            </div>
          ))}
        </div>
      </div>

      {/* Aside — action items / proposals / cadence / messages / notes panels */}
      <aside className="space-y-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-white dark:bg-gray-900 rounded-2xl p-6 shadow-sm animate-pulse">
            <div className="h-3 w-28 bg-stone-200 dark:bg-gray-800 rounded mb-4" />
            <div className="h-4 w-full bg-stone-200 dark:bg-gray-800 rounded mb-2" />
            <div className="h-4 w-2/3 bg-stone-200 dark:bg-gray-800 rounded" />
          </div>
        ))}
      </aside>
    </div>
  );
}
