import { View } from "react-native";
import { Skeleton } from "@/components/ui/Skeleton";
import { TransactionRowSkeleton } from "@/components/skeletons";

const STAGGER = 80;

/**
 * Named skeleton for the smart-search results section (never a spinner, per
 * the skeleton-loader rules) — a wireframe of the loaded layout: an intent
 * pills row, then five transaction rows (a realistic result-set size).
 * Lives under components/transactions/ rather than components/skeletons/
 * because it mirrors an embedded section, not a full screen.
 */
export function SmartSearchSkeleton() {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}>
        <Skeleton width={92} height={26} borderRadius={13} />
        <Skeleton width={72} height={26} borderRadius={13} />
        <Skeleton width={64} height={26} borderRadius={13} />
      </View>
      {[0, 1, 2, 3, 4].map((i) => (
        <TransactionRowSkeleton key={i} delay={i * STAGGER} />
      ))}
    </View>
  );
}
