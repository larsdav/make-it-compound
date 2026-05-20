export default function BillsLoading() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 animate-pulse">
      <div>
        <div className="h-3 bg-stone-200 dark:bg-gray-700 rounded w-20 mb-2" />
        <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded w-44" />
      </div>
      {[1, 2].map((m) => (
        <section key={m}>
          <div className="flex justify-between mb-3">
            <div className="h-5 bg-stone-200 dark:bg-gray-700 rounded w-32" />
            <div className="h-5 bg-stone-100 dark:bg-gray-700 rounded w-20" />
          </div>
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm divide-y divide-stone-100 dark:divide-gray-800">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-3.5">
                <div className="w-10 h-10 bg-stone-100 dark:bg-gray-700 rounded-xl shrink-0" />
                <div className="w-9 h-9 bg-stone-100 dark:bg-gray-700 rounded-xl shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3.5 bg-stone-200 dark:bg-gray-700 rounded w-36" />
                  <div className="h-3 bg-stone-100 dark:bg-gray-700 rounded w-20" />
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
