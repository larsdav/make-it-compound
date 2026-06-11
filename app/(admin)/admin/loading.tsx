export default function AdminLoading() {
  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 animate-pulse">
      <div className="h-10 w-48 bg-stone-200 dark:bg-dark-500 rounded-lg mb-10" />
      <div className="space-y-3">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-14 bg-stone-100 dark:bg-dark-600 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
