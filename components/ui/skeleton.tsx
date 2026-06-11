/**
 * Skeleton primitives — the atomic building blocks for every loading state.
 *
 * Rule: a skeleton is a wireframe of the real screen. Screen-level skeletons
 * (components/skeletons/screens/) compose these primitives + the shared
 * row/card skeletons (components/skeletons/) — they never draw their own
 * shimmer shapes with raw divs.
 *
 * Shimmer = `animate-pulse` (1.8s, overridden in app/globals.css) on the
 * brand neutral ramp: stone-200 (#E7E3D6) in light mode, dark-600 (#145C46)
 * in dark mode — never a generic gray. The `subtle` tone is one step lighter
 * for secondary lines so two-level text hierarchies read correctly.
 *
 * Accessibility: every primitive is aria-hidden. The screen-level skeleton
 * root carries the single announcement (aria-busy + aria-label) — see
 * SkeletonScreen in components/skeletons/SkeletonScreen.tsx.
 */

interface SkeletonProps {
  className?: string;
  rounded?: "none" | "sm" | "md" | "lg" | "full";
  /** One step lighter — secondary text lines, sub-labels. `none` emits no
   *  background classes so the caller can supply a custom tint (e.g. the
   *  amber eyebrow) without a Tailwind class conflict. */
  tone?: "default" | "subtle" | "none";
  /** Stagger offset in ms — rows pulse sequentially, not all at once. */
  delay?: number;
}

const ROUNDED = {
  none: "rounded-none",
  sm: "rounded-sm",
  md: "rounded-md",
  lg: "rounded-xl",
  full: "rounded-full",
} as const;

const TONE = {
  default: "bg-stone-200 dark:bg-dark-600",
  subtle: "bg-stone-100 dark:bg-dark-600/60",
  none: "",
} as const;

/** Base animated block — the atomic unit. */
export function Skeleton({ className = "", rounded = "md", tone = "default", delay }: SkeletonProps) {
  return (
    <div
      className={`animate-pulse ${TONE[tone]} ${ROUNDED[rounded]} ${className}`}
      style={delay ? { animationDelay: `${delay}ms` } : undefined}
      aria-hidden="true"
    />
  );
}

type LineProps = Omit<SkeletonProps, "rounded">;

/** Single line of text — width should match the approximate text length. */
export function SkeletonText({ className = "", ...rest }: LineProps) {
  return <Skeleton rounded="sm" className={`h-4 ${className}`} {...rest} />;
}

/** Heading — taller than a text line (h1/h2 ~text-2xl). */
export function SkeletonHeading({ className = "", ...rest }: LineProps) {
  return <Skeleton rounded="sm" className={`h-7 ${className}`} {...rest} />;
}

/** Large number — currency amounts, hero stat values. */
export function SkeletonAmount({ className = "", ...rest }: LineProps) {
  return <Skeleton rounded="sm" className={`h-10 ${className}`} {...rest} />;
}

/** Avatar / circular icon. */
export function SkeletonAvatar({
  size = "md",
  delay,
}: {
  size?: "sm" | "md" | "lg" | "xl";
  delay?: number;
}) {
  const sizeClass = { sm: "h-8 w-8", md: "h-10 w-10", lg: "h-12 w-12", xl: "h-16 w-16" }[size];
  return <Skeleton rounded="full" className={`${sizeClass} shrink-0`} delay={delay} />;
}

/** Card container — outer wrapper for a skeleton card (matches Card.tsx). */
export function SkeletonCard({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none p-4 ${className}`}
      aria-hidden="true"
    >
      {children}
    </div>
  );
}

/** Progress bar. */
export function SkeletonProgressBar({ className = "", ...rest }: LineProps) {
  return <Skeleton rounded="full" className={`h-2 w-full ${className}`} {...rest} />;
}

/** Badge / pill. */
export function SkeletonBadge({ className = "", ...rest }: LineProps) {
  return <Skeleton rounded="full" className={`h-5 w-16 ${className}`} {...rest} />;
}
