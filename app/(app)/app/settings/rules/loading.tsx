export default function RulesLoading() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 animate-pulse">
      <div className="h-8 w-40 bg-stone-200 dark:bg-gray-700 rounded-lg mb-6" />
      <div className="h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl mb-6" />
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-12 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
