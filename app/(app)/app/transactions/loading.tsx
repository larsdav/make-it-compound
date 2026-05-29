export default function TransactionsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 animate-pulse">
      {/* Header */}
      <div className="mb-6 flex items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="h-3 bg-stone-200 dark:bg-gray-700 rounded w-24" />
          <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded w-52" />
        </div>
        <div className="h-9 w-24 bg-stone-100 dark:bg-gray-800 rounded-xl" />
      </div>

      {/* Filters strip — month picker, account dropdown, search */}
      <div className="flex flex-wrap gap-2 mb-3">
        <div className="h-10 w-40 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        <div className="h-10 w-40 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        <div className="h-10 flex-1 min-w-[180px] bg-stone-100 dark:bg-gray-800 rounded-xl" />
      </div>

      {/* Totals strip */}
      <div className="grid grid-cols-2 gap-3 mb-6">
        <div className="h-16 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        <div className="h-16 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
      </div>

      {/* Action toolbar */}
      <div className="flex gap-2 mb-4">
        <div className="h-9 w-36 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        <div className="h-9 w-24 bg-stone-100 dark:bg-gray-800 rounded-xl" />
      </div>

      {/* Date-grouped transaction rows */}
      <div className="space-y-6">
        {[1, 2, 3].map((g) => (
          <div key={g}>
            <div className="flex items-center gap-3 mb-3">
              <div className="h-3 bg-stone-200 dark:bg-gray-700 rounded w-28" />
              <div className="flex-1 h-px bg-stone-200 dark:bg-gray-700" />
              <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-16" />
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none divide-y divide-stone-50 dark:divide-gray-800 overflow-hidden">
              {[1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-4 px-5 py-3.5">
                  <div className="w-9 h-9 bg-stone-100 dark:bg-gray-800 rounded-xl shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 bg-stone-200 dark:bg-gray-700 rounded w-40" />
                    <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-28" />
                  </div>
                  <div className="h-4 bg-stone-200 dark:bg-gray-700 rounded w-16" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
