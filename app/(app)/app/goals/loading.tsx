export default function GoalsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      {/* PageHeader — eyebrow + title */}
      <div className="mb-6">
        <div className="h-3 bg-amber-200/60 dark:bg-amber-800/30 rounded w-16 mb-1" />
        <div className="h-7 bg-stone-200 dark:bg-dark-500 rounded-lg w-36" />
      </div>

      {/* Goal cards grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-32 bg-stone-100 dark:bg-dark-600 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
