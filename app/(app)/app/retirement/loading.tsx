export default function RetirementLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6 animate-pulse">
      {/* Eyebrow + h1 + description */}
      <div>
        <div className="h-2.5 bg-amber-200/60 dark:bg-amber-800/30 rounded w-16 mb-1" />
        <div className="h-7 bg-stone-200 dark:bg-dark-500 rounded-lg w-56 mb-2" />
        <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-full max-w-lg" />
        <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-3/4 max-w-md mt-1" />
      </div>

      {/* Combined Projection card */}
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-5">
        <div className="flex items-baseline justify-between mb-4">
          <div className="h-3 bg-stone-200 dark:bg-dark-500 rounded w-40" />
          <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-32" />
        </div>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-stone-50 dark:bg-dark-600/60 rounded-xl p-3 sm:p-4 text-center space-y-2">
              <div className="h-2.5 bg-stone-200 dark:bg-dark-500 rounded w-12 mx-auto" />
              <div className="h-7 bg-stone-300 dark:bg-dark-400 rounded w-20 mx-auto" />
              <div className="h-2.5 bg-stone-100 dark:bg-dark-600 rounded w-24 mx-auto" />
            </div>
          ))}
        </div>
        <div className="mt-4 space-y-1">
          <div className="h-2 bg-stone-100 dark:bg-dark-600 rounded w-full" />
          <div className="h-2 bg-stone-100 dark:bg-dark-600 rounded w-5/6" />
        </div>
      </div>

      {/* Per-account sections */}
      <div className="space-y-4">
        {[3, 2].map((holdingCount, i) => (
          <div
            key={i}
            className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-4 sm:p-5"
          >
            {/* Account header */}
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="min-w-0 space-y-1.5">
                <div className="h-3.5 bg-stone-200 dark:bg-dark-500 rounded w-40" />
                <div className="h-2.5 bg-stone-100 dark:bg-dark-600 rounded w-56" />
              </div>
            </div>
            {/* Holding rows */}
            <ul className="space-y-2">
              {Array.from({ length: holdingCount }).map((_, j) => (
                <li key={j} className="bg-stone-50 dark:bg-dark-600/60 rounded-xl p-3">
                  <div className="space-y-1.5">
                    <div className="h-3.5 bg-stone-200 dark:bg-dark-500 rounded w-32" />
                    <div className="h-2.5 bg-stone-100 dark:bg-dark-600 rounded w-44" />
                    <div className="h-2 bg-stone-100 dark:bg-dark-600 rounded w-36" />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
