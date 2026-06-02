export default function AnalyticsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      {/* PageHeader — eyebrow + title + action slot */}
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <div className="h-3 bg-amber-200/60 dark:bg-amber-800/30 rounded w-16 mb-1" />
          <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded-lg w-40" />
        </div>
        <div className="h-9 bg-stone-200 dark:bg-gray-700 rounded-xl w-36 shrink-0" />
      </div>

      {/* SpendingCharts — stat cards row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        ))}
      </div>

      {/* Charts */}
      <div className="h-72 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
      <div className="h-56 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
    </div>
  );
}
