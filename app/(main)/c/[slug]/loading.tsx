export default function CoachLandingLoading() {
  return (
    <div className="max-w-3xl mx-auto px-6 py-16 animate-pulse" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading coach profile…</span>
      <div className="flex items-center gap-5 mb-8">
        <div className="h-20 w-20 bg-stone-200 dark:bg-gray-800 rounded-full" />
        <div className="flex-1">
          <div className="h-7 w-56 bg-stone-200 dark:bg-gray-800 rounded mb-3" />
          <div className="h-3 w-32 bg-stone-100 dark:bg-gray-800 rounded" />
        </div>
      </div>
      <div className="h-4 w-full bg-stone-100 dark:bg-gray-800 rounded mb-2" />
      <div className="h-4 w-5/6 bg-stone-100 dark:bg-gray-800 rounded mb-2" />
      <div className="h-4 w-4/6 bg-stone-100 dark:bg-gray-800 rounded mb-8" />
      <div className="h-12 w-48 bg-emerald-200 dark:bg-emerald-900/40 rounded-xl" />
    </div>
  );
}
