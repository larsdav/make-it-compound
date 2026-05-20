export default function InterestLoading() {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 animate-pulse">
      <div>
        <div className="h-3 bg-stone-200 dark:bg-gray-700 rounded w-20 mb-2" />
        <div className="h-7 bg-stone-200 dark:bg-gray-700 rounded w-64" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5">
            <div className="h-3 bg-stone-100 dark:bg-gray-700 rounded w-24 mb-3" />
            <div className="h-7 bg-stone-200 dark:bg-gray-600 rounded w-28" />
          </div>
        ))}
      </div>
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5 h-44" />
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm h-64" />
    </div>
  );
}
