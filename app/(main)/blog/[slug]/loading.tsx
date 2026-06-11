function Skeleton({ className }: { className?: string }) {
  return <div className={`bg-stone-200 rounded-xl animate-pulse ${className ?? ""}`} />;
}

export default function BlogPostLoading() {
  return (
    <>
      {/* Hero */}
      <div className="bg-gradient-deep-evergreen py-16 lg:py-24">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 space-y-4">
          <Skeleton className="h-4 w-24 opacity-30" />
          <Skeleton className="h-10 w-full opacity-30" />
          <Skeleton className="h-8 w-3/4 opacity-30" />
          <div className="flex items-center gap-3 pt-2">
            <Skeleton className="w-8 h-8 rounded-full opacity-30" />
            <Skeleton className="h-4 w-32 opacity-30" />
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-12">
            {/* Article */}
            <div className="space-y-4">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-5/6" />
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="h-6 w-full" />
              <div className="pt-4 space-y-3">
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-3/4" />
              </div>
              <div className="pt-4 space-y-3">
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-5/6" />
                <Skeleton className="h-5 w-full" />
              </div>
            </div>

            {/* Sidebar */}
            <aside className="hidden lg:flex flex-col gap-6">
              <Skeleton className="h-64 rounded-2xl" />
              <Skeleton className="h-40 rounded-2xl" />
            </aside>
          </div>
        </div>
      </div>
    </>
  );
}
