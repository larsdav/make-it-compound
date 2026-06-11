import { Skeleton, SkeletonAvatar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /blog: deep-evergreen hero (faded lines), featured-post
 * split card, 3-col grid of six post cards. Marketing is light-only — the
 * primitives' dark: classes are inert here.
 */
export function BlogIndexSkeleton() {
  return (
    <SkeletonScreen label="Loading blog">
      {/* Hero */}
      <div className="bg-gradient-deep-evergreen py-20 lg:py-28">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-4">
          <Skeleton className="h-4 w-20 mx-auto opacity-30" rounded="lg" />
          <Skeleton className="h-10 w-3/4 mx-auto opacity-30" rounded="lg" />
          <Skeleton className="h-5 w-2/3 mx-auto opacity-20" rounded="lg" />
        </div>
      </div>

      <div className="bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24 space-y-16">
          {/* Featured post */}
          <div className="bg-white rounded-3xl overflow-hidden shadow-sm">
            <div className="grid grid-cols-1 lg:grid-cols-2">
              <Skeleton className="aspect-[16/9] lg:aspect-auto lg:min-h-[340px]" rounded="none" />
              <div className="p-8 lg:p-12 space-y-4">
                <Skeleton className="h-4 w-32" rounded="lg" />
                <Skeleton className="h-8 w-full" rounded="lg" />
                <Skeleton className="h-5 w-5/6" rounded="lg" />
                <Skeleton className="h-5 w-4/6" rounded="lg" />
                <div className="flex items-center gap-3 pt-4">
                  <SkeletonAvatar size="sm" />
                  <Skeleton className="h-4 w-24" rounded="lg" />
                </div>
              </div>
            </div>
          </div>

          {/* Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="bg-white rounded-2xl overflow-hidden shadow-sm">
                <Skeleton className="aspect-[16/9]" rounded="none" delay={i * STAGGER} />
                <div className="p-6 space-y-3">
                  <Skeleton className="h-3 w-20" rounded="lg" delay={i * STAGGER} />
                  <Skeleton className="h-5 w-full" rounded="lg" delay={i * STAGGER} />
                  <Skeleton className="h-4 w-5/6" rounded="lg" delay={i * STAGGER} />
                  <Skeleton className="h-4 w-4/6" rounded="lg" delay={i * STAGGER} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </SkeletonScreen>
  );
}
