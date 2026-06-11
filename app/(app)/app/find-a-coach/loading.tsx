export default function FindACoachLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8" aria-busy="true">
      <div className="mb-6 animate-pulse">
        <div className="h-3 w-20 bg-stone-200 dark:bg-dark-500 rounded mb-2" />
        <div className="h-7 w-40 bg-stone-200 dark:bg-dark-500 rounded mb-2" />
        <div className="h-4 w-80 bg-stone-200 dark:bg-dark-500 rounded" />
      </div>
      <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-6 animate-pulse">
            <div className="flex items-start gap-4 mb-3">
              <div className="w-12 h-12 rounded-full bg-stone-200 dark:bg-dark-500 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-32 bg-stone-200 dark:bg-dark-500 rounded" />
                <div className="h-3 w-44 bg-stone-200 dark:bg-dark-500 rounded" />
              </div>
            </div>
            <div className="h-3 w-full bg-stone-200 dark:bg-dark-500 rounded mb-1" />
            <div className="h-3 w-5/6 bg-stone-200 dark:bg-dark-500 rounded mb-4" />
            <div className="h-9 w-full bg-stone-200 dark:bg-dark-500 rounded-xl" />
          </li>
        ))}
      </ul>
    </div>
  );
}
