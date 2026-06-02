export default function RulesLoading() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6 animate-pulse">
      {/* Inline header — eyebrow + title + description */}
      <div>
        <div className="h-3 bg-amber-200/60 dark:bg-amber-800/30 rounded w-16 mb-1" />
        <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded-lg w-56 mb-2" />
        <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-80" />
      </div>

      {/* Summary card */}
      <div className="h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl" />

      {/* Rule rows */}
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-12 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
