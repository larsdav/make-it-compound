export default function TaxesLoading() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-6 sm:py-8 space-y-6 sm:space-y-8 animate-pulse">
      {/* Header + year picker */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="h-3 bg-stone-200 dark:bg-gray-700 rounded w-20 mb-2" />
          <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded w-64" />
          <div className="h-3 bg-stone-100 dark:bg-gray-800 rounded w-80 mt-2" />
        </div>
        <div className="h-9 bg-stone-200 dark:bg-gray-700 rounded w-28 shrink-0" />
      </div>

      {/* Inputs panel */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm h-16" />

      {/* Standard vs itemized */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm h-44" />

      {/* Schedule A cards */}
      <div className="space-y-3">
        <div className="h-5 bg-stone-200 dark:bg-gray-700 rounded w-56" />
        {[1, 2, 3].map((i) => (
          <div key={i} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm h-20" />
        ))}
      </div>

      {/* Editor */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm h-16" />
    </div>
  );
}
