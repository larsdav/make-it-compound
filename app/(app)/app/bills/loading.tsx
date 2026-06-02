export default function BillsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      <div className="space-y-2">
        <div className="h-3 bg-stone-200 dark:bg-gray-700 rounded w-20" />
        <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded w-44" />
      </div>

      {/* "Coming up" callout */}
      <div className="h-16 bg-stone-100 dark:bg-gray-800 rounded-2xl" />

      {/* Hero calendar card */}
      <section>
        <div className="flex justify-between mb-3">
          <div className="h-5 bg-stone-200 dark:bg-gray-700 rounded w-32" />
          <div className="h-5 bg-stone-100 dark:bg-gray-800 rounded w-24" />
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-3 sm:p-4">
          <div className="grid grid-cols-7 gap-1 mb-1">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-4 bg-stone-100 dark:bg-gray-800 rounded mx-1.5" />
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: 35 }).map((_, i) => (
              <div key={i} className="aspect-square bg-stone-50 dark:bg-gray-800 rounded-lg" />
            ))}
          </div>
        </div>
      </section>

      {/* Future-month strip */}
      {[1, 2].map((m) => (
        <section key={m}>
          <div className="flex justify-between mb-2">
            <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-28" />
            <div className="h-4 bg-stone-100 dark:bg-gray-800 rounded w-20" />
          </div>
          <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm divide-y divide-stone-50 dark:divide-gray-800 overflow-hidden">
            {[1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-2.5">
                <div className="w-9 h-9 bg-stone-100 dark:bg-gray-800 rounded-xl shrink-0" />
                <div className="w-5 h-5 bg-stone-100 dark:bg-gray-800 rounded-full shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3.5 bg-stone-200 dark:bg-gray-700 rounded w-32" />
                  <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-20" />
                </div>
                <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-14" />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
