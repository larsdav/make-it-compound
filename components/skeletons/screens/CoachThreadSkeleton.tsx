import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/coach-thread: back link, eyebrow + title header, the
 * optional booking-callout card (rendered when the connected coach has a
 * scheduler URL), six alternating chat bubbles (incoming left / outgoing
 * right, the outgoing ones in the emerald wash), composer block.
 */
export function CoachThreadSkeleton() {
  return (
    <SkeletonScreen
      label="Loading messages"
      className="max-w-2xl mx-auto px-4 sm:px-6 py-6 sm:py-10"
    >
      {/* Back link + eyebrow + title header */}
      <header className="mb-4">
        <Skeleton className="h-3 w-40 mb-3" rounded="sm" tone="subtle" />
        <Skeleton
          className="h-3 w-14 mb-1 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className="h-7 w-32" rounded="sm" />
      </header>

      {/* Optional "Book a session" callout — SchedulerEmbed, shown when the
          connected coach has a booking URL on file. */}
      <div className="mb-6 rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 p-4 sm:p-6">
        <Skeleton className="h-4 w-32 mb-3" rounded="sm" />
        <Skeleton className="h-9 w-full rounded-xl" tone="subtle" />
      </div>

      <div className="space-y-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton
            key={i}
            className={`h-16 rounded-2xl ${
              i % 2 === 0
                ? "mr-16"
                : "ml-16 bg-emerald-50 dark:bg-emerald-950/30"
            }`}
            tone={i % 2 === 0 ? "subtle" : "none"}
            delay={i * STAGGER}
          />
        ))}
      </div>
      <Skeleton className="mt-6 h-24 rounded-2xl" tone="subtle" />
    </SkeletonScreen>
  );
}
