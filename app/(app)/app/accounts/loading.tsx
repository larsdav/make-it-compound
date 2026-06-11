export default function AccountsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      <div className="space-y-2">
        <div className="h-3 bg-stone-200 dark:bg-dark-500 rounded w-24" />
        <div className="h-7 bg-stone-200 dark:bg-dark-500 rounded w-44" />
      </div>

      {/* 3-stat grid (NetWorth / Assets / Debt) */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="bg-stone-100 dark:bg-dark-600 rounded-2xl px-3 py-3 sm:px-5 sm:py-4 h-[60px] sm:h-[80px]">
            <div className="h-2.5 bg-stone-200 dark:bg-dark-500 rounded w-12 mb-2" />
            <div className="h-4 sm:h-5 bg-stone-200 dark:bg-dark-500 rounded w-16" />
          </div>
        ))}
      </div>

      {/* Connect-bank pill */}
      <div className="flex justify-end">
        <div className="h-8 w-40 bg-stone-100 dark:bg-dark-600 rounded-xl" />
      </div>

      {/* Account institution group cards */}
      {[1, 2].map((g) => (
        <div key={g} className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-dark-300">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-stone-100 dark:bg-dark-600 rounded-xl" />
              <div className="h-4 bg-stone-200 dark:bg-dark-500 rounded w-32" />
            </div>
            <div className="h-4 bg-stone-200 dark:bg-dark-500 rounded w-20" />
          </div>
          <div className="divide-y divide-stone-50 dark:divide-dark-300">
            {[1, 2].map((i) => (
              <div key={i} className="flex items-center gap-4 px-6 py-4">
                <div className="flex-1 space-y-1.5">
                  <div className="h-3.5 bg-stone-200 dark:bg-dark-500 rounded w-36" />
                  <div className="h-3 bg-stone-100 dark:bg-dark-600 rounded w-20" />
                </div>
                <div className="hidden sm:block w-[72px] h-[22px] bg-stone-100 dark:bg-dark-600 rounded" />
                <div className="text-right space-y-1.5 shrink-0">
                  <div className="h-4 bg-stone-200 dark:bg-dark-500 rounded w-20" />
                  <div className="h-2.5 bg-stone-100 dark:bg-dark-600 rounded w-16" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
