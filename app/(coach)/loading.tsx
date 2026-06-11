import { CoachDashboardSkeleton } from "@/components/skeletons";

/**
 * Segment-level fallback for /coach/* — per-route loading.tsx files
 * override this where the layout differs.
 */
export default function CoachLoading() {
  return <CoachDashboardSkeleton />;
}
