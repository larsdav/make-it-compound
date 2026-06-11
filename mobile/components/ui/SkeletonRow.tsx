import { TransactionRowSkeleton } from "../skeletons/TransactionRowSkeleton";

/**
 * @deprecated Use TransactionRowSkeleton from components/skeletons (same
 * shape, now matched to the real TransactionRow's exact dimensions and
 * supporting the 80ms stagger `delay`). Kept as an alias so older imports
 * keep rendering correctly.
 */
export function SkeletonRow({ delay }: { delay?: number }) {
  return <TransactionRowSkeleton delay={delay} />;
}
