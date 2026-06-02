/**
 * Generic skeleton for /coach/* routes — header bar, stat cards, table-ish
 * rows. Closer to the typical dashboard layout than a spinner so the page
 * doesn't visually pop when the real content lands.
 *
 * Per-route loading.tsx files override this where the layout differs.
 */
export default function CoachLoading() {
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>

      {/* Header skeleton — matches PageShell + PageHeader (eyebrow mb-1, h1 text-2xl, mb-6) */}
      <div className="mb-6 animate-pulse">
        <div className="h-3 w-16 bg-stone-200 dark:bg-gray-800 rounded mb-1.5" />
        <div className="h-7 w-48 bg-stone-200 dark:bg-gray-800 rounded" />
      </div>

      {/* Stat cards skeleton */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm animate-pulse">
            <div className="h-3 w-20 bg-stone-200 dark:bg-gray-800 rounded mb-3" />
            <div className="h-7 w-12 bg-stone-200 dark:bg-gray-800 rounded" />
          </div>
        ))}
      </div>

      {/* Table-ish skeleton */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
        <div className="px-6 py-3 border-b border-stone-100 dark:border-gray-800">
          <div className="h-3 w-32 bg-stone-200 dark:bg-gray-800 rounded animate-pulse" />
        </div>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="px-6 py-4 border-t border-stone-100 dark:border-gray-800 flex items-center gap-4 animate-pulse">
            <div className="h-4 flex-1 bg-stone-200 dark:bg-gray-800 rounded" />
            <div className="h-4 w-24 bg-stone-200 dark:bg-gray-800 rounded" />
            <div className="h-4 w-20 bg-stone-200 dark:bg-gray-800 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}
