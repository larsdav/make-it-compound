export default function AppLoading() {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-pulse">
      <div className="h-8 w-48 bg-stone-200 dark:bg-gray-700 rounded-lg mb-6" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-28 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
        ))}
      </div>
      <div className="h-64 bg-stone-100 dark:bg-gray-800 rounded-2xl mb-4" />
      <div className="h-40 bg-stone-100 dark:bg-gray-800 rounded-2xl" />
    </div>
  );
}
