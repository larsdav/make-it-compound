/**
 * Skeleton for /coach/insights. Layout-matching shimmer cards so the
 * page doesn't jump when data resolves. Includes ARIA so screen readers
 * announce the load.
 */
export default function CoachInsightsLoading() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8" aria-busy="true" aria-live="polite">
      <header className="mb-6">
        <div className="h-3 w-16 bg-stone-200 dark:bg-dark-600 rounded mb-1.5 animate-pulse" />
        <div className="h-7 w-64 bg-stone-200 dark:bg-dark-600 rounded animate-pulse" />
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
            <div className="h-3 w-20 bg-stone-200 dark:bg-dark-600 rounded mb-3 animate-pulse" />
            <div className="h-7 w-32 bg-stone-200 dark:bg-dark-600 rounded animate-pulse" />
          </div>
        ))}
      </div>

      <div className="bg-white dark:bg-dark-700 rounded-2xl p-6 mb-6">
        <div className="h-4 w-40 bg-stone-200 dark:bg-dark-600 rounded mb-4 animate-pulse" />
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="h-3 w-3 bg-stone-200 dark:bg-dark-600 rounded animate-pulse" />
              <div className="h-3 flex-1 bg-stone-200 dark:bg-dark-600 rounded animate-pulse" />
              <div className="h-3 w-16 bg-stone-200 dark:bg-dark-600 rounded animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
