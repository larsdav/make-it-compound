import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Reusable wireframe for the admin list routes (/admin/users, /clients,
 * /coaches, /subscriptions, /invites, /audit, /orphaned-items,
 * /recurring-streams) — eyebrow + h1 header, then a bordered table card
 * (`table className="w-full min-w-[700px]"`) with a header row and N
 * column-structured placeholder rows. `cols` sizes the column widths so a
 * 7-col users table doesn't look identical to a 3-col audit table.
 */
export function AdminTableSkeleton({
  rows = 8,
  cols = 5,
  titleWidth = "w-48",
}: {
  /** Number of placeholder body rows. */
  rows?: number;
  /** Number of columns in the header + each row. */
  cols?: number;
  /** Width of the h1 skeleton bar. */
  titleWidth?: string;
}) {
  const colWidths = ["w-32", "w-40", "w-20", "w-24", "w-16", "w-28", "w-20", "w-16"];

  return (
    <SkeletonScreen
      label="Loading"
      className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14"
    >
      <header className="mb-10">
        <Skeleton
          className="h-3 w-14 mb-2 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className={`h-8 ${titleWidth} mb-2`} rounded="lg" />
        <Skeleton className="h-3 w-32" rounded="sm" tone="subtle" />
      </header>

      <SkeletonCard className="p-0 overflow-hidden">
        {/* Header row */}
        <div className="flex items-center gap-4 px-6 py-3 bg-stone-50 dark:bg-ink-750">
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton
              key={c}
              className={`h-2.5 ${colWidths[c % colWidths.length]}`}
              rounded="sm"
              tone="subtle"
            />
          ))}
        </div>
        {/* Body rows */}
        {Array.from({ length: rows }, (_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 px-6 py-3.5 border-t border-stone-100 dark:border-white/8"
          >
            {Array.from({ length: cols }, (_, c) => (
              <Skeleton
                key={c}
                className={`h-3.5 ${colWidths[c % colWidths.length]}`}
                rounded="sm"
                tone={c === 0 ? "default" : "subtle"}
                delay={i * STAGGER}
              />
            ))}
          </div>
        ))}
      </SkeletonCard>
    </SkeletonScreen>
  );
}
