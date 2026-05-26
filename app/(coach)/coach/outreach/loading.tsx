export default function CoachOutreachLoading() {
  return (
    <div className="max-w-3xl mx-auto px-6 lg:px-10 py-10 lg:py-14" aria-busy="true" aria-live="polite">
      <div className="h-3 w-16 bg-stone-200 dark:bg-gray-800 rounded mb-3 animate-pulse" />
      <div className="h-8 w-40 bg-stone-200 dark:bg-gray-800 rounded mb-4 animate-pulse" />
      <div className="h-3 w-full max-w-xl bg-stone-200 dark:bg-gray-800 rounded mb-8 animate-pulse" />
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm mb-4">
          <div className="h-4 w-32 bg-stone-200 dark:bg-gray-800 rounded mb-3 animate-pulse" />
          <div className="h-16 bg-stone-100 dark:bg-gray-800 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}
