export default function AppLoading() {
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6 animate-pulse">
      {/* BudgetHealth + SpendingInsight two-col */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="h-32 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        <div className="h-32 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
      </div>

      {/* Net worth hero — matches the brand-green card */}
      <div className="bg-brand-green/10 dark:bg-emerald-950/30 rounded-2xl px-5 py-6 sm:px-8 sm:py-8">
        <div className="h-3 bg-emerald-700/20 dark:bg-emerald-300/20 rounded w-24 mb-2" />
        <div className="h-10 bg-emerald-700/30 dark:bg-emerald-300/30 rounded-lg w-56 mb-5" />
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-1.5">
              <div className="h-3 bg-emerald-700/20 dark:bg-emerald-300/20 rounded w-16" />
              <div className="h-4 bg-emerald-700/30 dark:bg-emerald-300/30 rounded w-20" />
            </div>
          ))}
        </div>
      </div>

      {/* Safe-to-Spend */}
      <div className="h-28 bg-stone-100 dark:bg-gray-800 rounded-2xl" />

      {/* Charts row */}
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
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none">
        <div className="px-6 py-4 border-b border-stone-100 dark:border-gray-800">
          <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-40" />
        </div>
        <div className="divide-y divide-stone-100 dark:divide-gray-800">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex items-center gap-4 px-6 py-3.5">
              <div className="w-9 h-9 bg-stone-100 dark:bg-gray-700 rounded-xl shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3.5 bg-stone-200 dark:bg-gray-700 rounded w-36" />
                <div className="h-3 bg-stone-100 dark:bg-gray-700 rounded w-24" />
              </div>
              <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
