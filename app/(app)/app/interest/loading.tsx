export default function InterestLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      <div>
        <div className="h-3 bg-stone-200 dark:bg-dark-500 rounded w-20 mb-2" />
        <div className="h-7 bg-stone-200 dark:bg-dark-500 rounded w-64" />
        <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-80 mt-2" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-5">
            <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-24 mb-3" />
            <div className="h-7 bg-stone-200 dark:bg-dark-400 rounded w-28" />
            <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-20 mt-2" />
          </div>
        ))}
      </div>
      {/* Biggest culprit */}
      <div className="bg-stone-100 dark:bg-dark-600 rounded-2xl h-20" />
      {/* Per-account breakdown */}
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm">
        <div className="h-12 border-b border-stone-100 dark:border-dark-300" />
        {[1, 2, 3].map((i) => (
          <div key={i} className="px-5 py-3 border-b border-stone-50 dark:border-dark-300 last:border-0">
            <div className="flex items-center gap-3 mb-1.5">
              <div className="flex-1">
                <div className="h-3 bg-stone-200 dark:bg-dark-500 rounded w-40 mb-1.5" />
                <div className="h-2.5 bg-stone-100 dark:bg-dark-600 rounded w-24" />
              </div>
              <div className="h-3 bg-stone-200 dark:bg-dark-500 rounded w-16" />
            </div>
            <div className="h-1 bg-stone-100 dark:bg-dark-600 rounded-full" />
          </div>
        ))}
      </div>
      {/* Chart */}
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-5 h-44" />
      {/* Recent */}
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-64" />
    </div>
  );
}
