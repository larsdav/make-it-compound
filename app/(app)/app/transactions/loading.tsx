export default function TransactionsLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-pulse">
      <div className="h-8 w-40 bg-stone-200 dark:bg-gray-700 rounded-lg mb-6" />
      <div className="flex gap-3 mb-6">
        <div className="h-10 w-32 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        <div className="h-10 flex-1 bg-stone-100 dark:bg-gray-800 rounded-xl" />
        <div className="h-10 w-28 bg-stone-100 dark:bg-gray-800 rounded-xl" />
      </div>
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="h-14 bg-stone-100 dark:bg-gray-800 rounded-xl mb-2" />
      ))}
    </div>
  );
}
