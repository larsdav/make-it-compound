export default function CoachOutreachLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse" aria-busy="true" aria-live="polite">
      {/* PageHeader — eyebrow + title + description */}
      <div className="mb-6">
        <div className="h-3 bg-amber-200/60 dark:bg-amber-800/30 rounded w-14 mb-1" />
        <div className="h-7 bg-stone-200 dark:bg-dark-600 rounded w-36 mb-2" />
        <div className="h-3 bg-stone-200 dark:bg-dark-600 rounded max-w-xl" />
      </div>

      {/* Step cards */}
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="bg-white dark:bg-dark-700 rounded-2xl p-5 shadow-sm">
          <div className="h-4 w-32 bg-stone-200 dark:bg-dark-600 rounded mb-3" />
          <div className="h-16 bg-stone-100 dark:bg-dark-600 rounded" />
        </div>
      ))}
    </div>
  );
}
