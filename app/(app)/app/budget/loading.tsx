export default function BudgetLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      {/* PageHeader — eyebrow + title */}
      <div className="mb-6">
        <div className="h-3 bg-amber-200/60 dark:bg-amber-800/30 rounded w-14 mb-1" />
        <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded-lg w-36" />
      </div>

      {/* Budget health / rollover summary */}
      <div className="h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl" />

      {/* Category rows */}
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-16 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
