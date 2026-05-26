export default function AnalyticsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8 animate-pulse">
      <div className="h-8 w-36 bg-stone-200 dark:bg-gray-700 rounded-lg mb-6" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        ))}
      </div>
      <div className="h-72 bg-stone-100 dark:bg-gray-800 rounded-2xl mb-4" />
      <div className="h-56 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
    </div>
  );
}
