export default function SettingsLoading() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 animate-pulse">
      <div className="h-8 w-28 bg-stone-200 dark:bg-gray-700 rounded-lg mb-6" />
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="h-40 bg-stone-100 dark:bg-gray-800 rounded-2xl mb-4" />
      ))}
    </div>
  );
}
