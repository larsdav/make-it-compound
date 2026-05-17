export default function BudgetLoading() {
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-pulse">
      <div className="h-8 w-36 bg-stone-200 dark:bg-gray-700 rounded-lg mb-6" />
      <div className="h-24 bg-stone-100 dark:bg-gray-800 rounded-2xl mb-4" />
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="h-16 bg-stone-100 dark:bg-gray-800 rounded-xl mb-3" />
      ))}
    </div>
  );
}
