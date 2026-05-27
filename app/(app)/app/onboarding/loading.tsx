export default function OnboardingLoading() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-12 animate-pulse" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="h-3 w-20 bg-stone-200 dark:bg-gray-800 rounded mb-3" />
      <div className="h-9 w-72 bg-stone-200 dark:bg-gray-800 rounded mb-6" />
      <div className="h-4 w-full bg-stone-100 dark:bg-gray-800 rounded mb-2" />
      <div className="h-4 w-5/6 bg-stone-100 dark:bg-gray-800 rounded mb-8" />
      <div className="h-32 bg-stone-100 dark:bg-gray-800 rounded-2xl mb-4" />
      <div className="h-12 w-40 bg-emerald-200 dark:bg-emerald-900/40 rounded-xl" />
    </div>
  );
}
