export default function ReportsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8" aria-busy="true">
      <div className="mb-6 animate-pulse">
        <div className="h-3 w-20 bg-stone-200 dark:bg-dark-500 rounded mb-2" />
        <div className="h-7 w-44 bg-stone-200 dark:bg-dark-500 rounded mb-2" />
        <div className="h-4 w-72 bg-stone-200 dark:bg-dark-500 rounded" />
      </div>
      <ul className="space-y-3">
        {[0, 1, 2].map((i) => (
          <li key={i} className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-5 animate-pulse">
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1">
                <div className="h-3 w-24 bg-stone-200 dark:bg-dark-500 rounded mb-2" />
                <div className="h-4 w-3/4 bg-stone-200 dark:bg-dark-500 rounded mb-3" />
                <div className="flex gap-4">
                  <div className="h-3 w-20 bg-stone-200 dark:bg-dark-500 rounded" />
                  <div className="h-3 w-20 bg-stone-200 dark:bg-dark-500 rounded" />
                  <div className="h-3 w-20 bg-stone-200 dark:bg-dark-500 rounded" />
                </div>
              </div>
              <div className="w-12 h-12 rounded-full bg-stone-200 dark:bg-dark-500" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
