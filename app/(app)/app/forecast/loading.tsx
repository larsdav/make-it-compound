export default function ForecastLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      <div>
        <div className="h-3 bg-stone-200 dark:bg-dark-500 rounded w-24 mb-2" />
        <div className="h-7 bg-stone-200 dark:bg-dark-500 rounded w-56" />
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm px-5 py-4">
            <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-28 mb-3" />
            <div className="h-6 bg-stone-200 dark:bg-dark-400 rounded w-24" />
          </div>
        ))}
      </div>
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-24" />
        ))}
      </div>
    </div>
  );
}
