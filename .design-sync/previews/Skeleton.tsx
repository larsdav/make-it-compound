import {
  Skeleton,
  SkeletonText,
  SkeletonAmount,
  SkeletonAvatar,
  SkeletonCard,
  SkeletonProgressBar,
  SkeletonBadge,
} from "make-it-compound";

export function Primitives() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 320 }}>
      <SkeletonText className="w-3/4" />
      <SkeletonText className="w-1/2" tone="subtle" />
      <SkeletonAmount className="w-40" />
      <SkeletonProgressBar />
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <SkeletonAvatar size="md" />
        <SkeletonBadge />
      </div>
    </div>
  );
}

export function LoadingCard() {
  // A wireframe of a real budget-category card — same shapes, same order.
  return (
    <SkeletonCard className="max-w-sm">
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <SkeletonAvatar size="lg" />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
          <SkeletonText className="w-2/3" />
          <SkeletonText className="w-1/3" tone="subtle" />
        </div>
      </div>
      <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <SkeletonAmount className="w-28" />
        <SkeletonProgressBar />
      </div>
    </SkeletonCard>
  );
}

export function Block() {
  return <Skeleton className="h-24 w-full max-w-xs" rounded="lg" />;
}
