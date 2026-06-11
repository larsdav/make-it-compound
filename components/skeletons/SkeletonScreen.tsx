/**
 * Accessibility root for every screen-level skeleton. Screen readers hear the
 * single label ("Loading dashboard") once; the individual shapes inside are
 * all aria-hidden via the primitives in components/ui/skeleton.tsx.
 */
export function SkeletonScreen({
  label = "Loading",
  className = "",
  children,
}: {
  label?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={className}>
      {children}
    </div>
  );
}
