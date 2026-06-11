function Skeleton({ className }: { className?: string }) {
  return <div className={`bg-stone-200 rounded-xl animate-pulse ${className ?? ""}`} />;
}

export default function BlogLoading() {
  return (
    <>
      {/* Hero skeleton */}
      <div className="bg-gradient-deep-evergreen py-20 lg:py-28">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-4">
          <Skeleton className="h-4 w-20 mx-auto opacity-30" />
          <Skeleton className="h-10 w-3/4 mx-auto opacity-30" />
          <Skeleton className="h-5 w-2/3 mx-auto opacity-20" />
        </div>
      </div>

      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24 space-y-16">
          {/* Featured post skeleton */}
          <div className="bg-white rounded-3xl overflow-hidden shadow-sm">
            <div className="grid grid-cols-1 lg:grid-cols-2">
              <Skeleton className="aspect-[16/9] lg:aspect-auto lg:min-h-[340px] rounded-none" />
              <div className="p-8 lg:p-12 space-y-4">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-5 w-5/6" />
                <Skeleton className="h-5 w-4/6" />
                <div className="flex items-center gap-3 pt-4">
                  <Skeleton className="w-8 h-8 rounded-full" />
                  <Skeleton className="h-4 w-24" />
                </div>
              </div>
            </div>
          </div>

          {/* Grid skeleton */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="bg-white rounded-2xl overflow-hidden shadow-sm">
                <Skeleton className="aspect-[16/9] rounded-none" />
                <div className="p-6 space-y-3">
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-5 w-full" />
                  <Skeleton className="h-4 w-5/6" />
                  <Skeleton className="h-4 w-4/6" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
