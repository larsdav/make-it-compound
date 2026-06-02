export default function CoachThreadLoading() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 sm:py-10 animate-pulse" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading messages…</span>
      <div className="h-7 w-44 bg-stone-200 dark:bg-gray-800 rounded mb-6" />
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className={`h-16 rounded-2xl ${i % 2 === 0 ? "bg-stone-100 dark:bg-gray-800 mr-16" : "bg-emerald-50 dark:bg-emerald-950/30 ml-16"}`}
          />
        ))}
      </div>
      <div className="mt-6 h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
    </div>
  );
}
