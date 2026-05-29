export default function AppLoading() {
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      {/* PageHeader — eyebrow + h1 */}
      <div className="mb-6">
        <div className="h-3 bg-amber-200/60 dark:bg-amber-800/30 rounded w-12 mb-1" />
        <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded-lg w-32" />
      </div>

      {/* DashboardStatStrip — 3-col stat row */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-stone-100 dark:divide-gray-800">
        {[1, 2, 3].map((i) => (
          <div key={i} className="px-5 py-4 sm:py-5 space-y-2">
            <div className="h-2.5 bg-stone-100 dark:bg-gray-800 rounded w-16" />
            <div className="h-8 bg-stone-200 dark:bg-gray-700 rounded-md w-32" />
            <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-24" />
          </div>
        ))}
      </div>

      {/* BudgetHealth + SpendingInsight two-col */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="h-32 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        <div className="h-32 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
      </div>

      {/* Charts row — net worth history + cash flow */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="h-64 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        <div className="h-64 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
      </div>

      {/* Budget bar card */}
      <div className="h-28 bg-stone-100 dark:bg-gray-800 rounded-2xl" />

      {/* Top spending + goals two-col */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="h-56 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        <div className="h-56 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
      </div>

      {/* Recent transactions list */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none">
        <div className="px-6 py-4 border-b border-stone-100 dark:border-gray-800">
          <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-40" />
        </div>
        <div className="divide-y divide-stone-100 dark:divide-gray-800">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex items-center gap-4 px-6 py-3.5">
              <div className="w-9 h-9 bg-stone-100 dark:bg-gray-800 rounded-xl shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3.5 bg-stone-200 dark:bg-gray-700 rounded w-36" />
                <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-24" />
              </div>
              <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
